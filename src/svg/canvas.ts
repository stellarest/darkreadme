/**
 * Ink on a transparent canvas in an SVG (SPEC 4.3): the raster rules
 * (`raster/canvas.ts`) carried out in the markup.
 *
 * The converted SVG is rendered and its ink on the canvas is found the way it
 * is found in a raster. Each color slot is then judged by the pixels it
 * paints:
 *
 * - ink on the canvas only: it takes the canvas tone;
 * - ink on a panel only: it keeps its normal tone;
 * - both (one style rule for the labels on the canvas and the text in the
 *   boxes): it takes the canvas tone, and the elements that lie on a panel
 *   get their normal tone pinned inline;
 * - unknown (a color that could not be located): it takes the canvas tone,
 *   which reads on a panel too, if less brightly.
 *
 * An element that itself lies on both, or a color that cannot be pinned, goes
 * with the canvas. The pins are proved by rendering: every pixel must show
 * its normal or its canvas tone, and ink on the canvas the latter. Otherwise
 * there are no pins, and the contrast guard judges what the canvas tone does
 * to the panels.
 */

import type { Rgb8 } from '../color/transform.js';
import {
  createInkTones,
  hasCanvas,
  locateCanvasInk,
  ON_CANVAS,
  ON_PANEL,
  type InkOptions,
} from '../raster/canvas.js';
import { spread } from '../raster/guard.js';
import { decodeRgba, type RgbaImage } from '../raster/pixels.js';
import { hex, marker, markerIndex, MARKER_RENDERING, renderLike } from './markers.js';
import type { SvgRaster } from './render.js';
import type { SvgConversion } from './selective.js';
import { rewriteSvg, type SvgSlot } from './transform.js';

export const SVG_CANVAS = {
  /** The part of a slot or an element on one side counts from this many pixels... */
  minPixels: 4,
  /** ...and this share of all its pixels. */
  minShare: 0.02,
  /** Renderings to find out which elements paint; each leaves out those that proved wrong. */
  rounds: 3,
  /** Largest channel difference between two renderings of the same color. */
  sameColor: 2,
  /** The pins are dropped when this many pixels, and this share, came out wrong. */
  wrongPixels: 32,
  wrongShare: 0.001,
} as const;

/** What is known about the color slots of an SVG after its conversion. */
export interface SlotPaint {
  slots: SvgSlot[];
  /** The slot painting each pixel of the rendering, or -1; absent when nothing was located. */
  painted?: Int32Array;
  /** Pixels of slots that show through a blend only. */
  blended?: ReadonlyMap<number, Int32Array>;
  /** The color of each slot in the converted SVG; null when it is left as written. */
  colorOf(slot: number): Rgb8 | null;
  /** Declarations pinned to keep the original color of an element, by element number. */
  pins?: ReadonlyMap<number, string>;
}

/** Does one part of a whole amount to more than stray pixels? */
const counts = (part: number, whole: number) =>
  part >= SVG_CANVAS.minPixels && part >= whole * SVG_CANVAS.minShare;

/**
 * Give the ink on the transparent canvas of a converted SVG its tone.
 * `normal` is what the engine makes of a color. Returns the conversion as it is when it has no canvas
 * or no such ink; `variant` is set whenever the result could be rendered.
 */
export async function evenSvgInk(
  source: string,
  conversion: SvgConversion,
  bg: Rgb8,
  fg: Rgb8,
  toneOf: (src: Rgb8) => Rgb8,
  options: InkOptions = {},
): Promise<SvgConversion> {
  const { raster, paint } = conversion;
  if (!raster || !paint || !hasCanvas(raster.image)) return conversion;
  const keepsVivid = conversion.engine.engine === 'selective';
  const tones = createInkTones(bg, fg, toneOf, keepsVivid, options);
  if (!tones.canvas && !tones.readable) return conversion;
  const normal = conversion.variant ?? (await renderLike(conversion.svg, raster));
  if (!normal) return conversion;
  const { slots, painted, blended } = paint;
  const ink = locateCanvasInk(raster.image, normal, tones);
  if (ink.pixels === 0) return { ...conversion, variant: normal };

  const n = ink.where.length;
  const { width, height } = normal;
  /** The tones every slot may take on the canvas: as ink that reads, and as other ink. */
  const own = slots.map((slot, k) => {
    const color = slot.used ? paint.colorOf(k) : null;
    if (!color) return null;
    const even = tones.canvas ? tones.canvas.rgb8(slot.rgb, color, keepsVivid) : color;
    const read = tones.readable ? tones.readable.rgb8(slot.rgb, even) : even;
    const other = (tone: Rgb8) => (tone.join() === color.join() ? null : tone);
    return { even: other(even), read: other(read) };
  });
  /** The canvas tone of every slot that has one of its own. */
  const toned = own.map((tone) => tone && tone.read);

  // What each of these slots paints: ink on the canvas, or ink on a panel.
  // The renderings are anti-aliased, the markers are not: one pixel of slack.
  const onCanvas = spread(
    ink.where.map((where) => (where === ON_CANVAS ? 1 : 0)),
    width,
    height,
    1,
  );
  const canvasPixels = new Int32Array(slots.length);
  const readPixels = new Int32Array(slots.length);
  const allPixels = new Int32Array(slots.length);
  const count = (slot: number, i: number) => {
    // An element whose original color was pinned is not ink.
    if (!own[slot] || sameColor(raster.image, normal, i, 0)) return;
    allPixels[slot]!++;
    if (onCanvas[i]) canvasPixels[slot]!++;
    if (ink.reads[i]) readPixels[slot]!++;
  };
  if (painted) for (let i = 0; i < n; i++) if ((painted[i] as number) >= 0) count(painted[i]!, i);
  for (const [slot, pixels] of blended ?? []) for (const i of pixels) count(slot, i);

  const shared = new Set<number>();
  let canvasSlots = 0;
  for (let k = 0; k < slots.length; k++) {
    const all = allPixels[k] as number;
    const canvas = canvasPixels[k] as number;
    // A box with text on it borders the canvas, but is not ink that reads.
    const reads = readPixels[k] as number;
    if (all > 0 && (reads === 0 || reads < canvas * SVG_CANVAS.minShare))
      toned[k] = own[k]?.even ?? null;
    if (!toned[k]) continue;
    if (all > 0 && !counts(canvas, all) && (counts(all - canvas, all) || canvas === 0)) {
      toned[k] = null;
      continue;
    }
    if (all > 0) canvasSlots++;
    if (counts(all - canvas, all)) shared.add(k);
  }

  const rewrite = (pins: ReadonlyMap<number, string>) =>
    rewriteSvg(source, (_rgb, slot) => toned[slot] ?? paint.colorOf(slot), {
      pin: (element) => {
        const declarations = [paint.pins?.get(element), pins.get(element)].filter(Boolean);
        return declarations.length > 0 ? declarations.join(';') : null;
      },
    }).svg;
  const whole = rewrite(new Map());
  const evened = await renderLike(whole, raster);
  if (!evened) return { ...conversion, variant: normal };
  const finish = (svg: string, variant: RgbaImage, pinned: number): SvgConversion => {
    const changed = new Uint8Array(n);
    for (let i = 0; i < n; i++)
      if (!sameColor(normal, variant, i, 0)) changed[i] = onCanvas[i] ? ON_CANVAS : ON_PANEL;
    return {
      ...conversion,
      svg,
      variant,
      canvasInk: changed,
      engine: {
        ...conversion.engine,
        canvasSlots,
        ...(shared.size > 0 ? { canvasShared: shared.size, canvasPinned: pinned } : {}),
      },
    };
  };
  if (shared.size === 0 || !painted) return finish(whole, evened, 0);

  const pins = await pinPanelElements(source, paint, painted, shared, onCanvas, raster);
  if (pins.size === 0) return finish(whole, evened, 0);
  const svg = rewrite(pins);
  const variant = await renderLike(svg, raster);
  if (!variant) return finish(whole, evened, 0);
  // The proof.
  let wrong = 0;
  for (let i = 0; i < n; i++) {
    const { sameColor: slack } = SVG_CANVAS;
    if (sameColor(variant, evened, i, slack)) continue;
    if (ink.where[i] === ON_CANVAS || !sameColor(variant, normal, i, slack)) wrong++;
  }
  return wrong >= Math.max(SVG_CANVAS.wrongPixels, n * SVG_CANVAS.wrongShare)
    ? finish(whole, evened, 0)
    : finish(svg, variant, pins.size);
}

/** Does pixel `i` have the same color and alpha in both images, up to `slack` per channel? */
function sameColor(a: RgbaImage, b: RgbaImage, i: number, slack: number): boolean {
  for (let p = i * 4; p < i * 4 + 4; p++)
    if (Math.abs((a.data[p] as number) - (b.data[p] as number)) > slack) return false;
  return true;
}

/**
 * The elements that paint a shared slot on panels only, with the declaration
 * that pins the slot's normal color on each.
 *
 * Which element paints a pixel is found by pinning a marker on every element.
 * That also fills an element that has no fill, and hides what lies below it.
 * Such an element gives itself away: it shows where the slots say that
 * something else, or nothing, is painted. It is left out of the next round.
 */
async function pinPanelElements(
  source: string,
  paint: SlotPaint,
  painted: Int32Array,
  shared: ReadonlySet<number>,
  onCanvas: Uint8Array,
  raster: SvgRaster,
): Promise<Map<number, string>> {
  const { slots } = paint;
  const pins = new Map<number, string>();
  for (const property of ['fill', 'stroke']) {
    // `currentColor` may be the fill or the stroke of an element.
    const wanted = new Set(
      [...shared].filter((k) => {
        const slot = slots[k] as SvgSlot;
        return !slot.translucent && (slot.property === property || slot.property === 'color');
      }),
    );
    if (wanted.size === 0) continue;
    const excluded = new Set<number>();
    /** Per element: pixels it paints, by slot, and those among them on the canvas. */
    let shows = new Map<number, Map<number, { all: number; canvas: number }>>();
    for (let round = 0; round < SVG_CANVAS.rounds; round++) {
      const elements = new Set<number>();
      const marked = rewriteSvg(source, (_rgb, slot) => marker(slot), {
        rootAttributes: MARKER_RENDERING,
        pin: (element) => {
          if (excluded.has(element)) return null;
          elements.add(element);
          return `${property}:${hex(marker(slots.length + element))}`;
        },
      });
      let image;
      try {
        image = await decodeRgba(Buffer.from(marked.svg, 'utf8'), { density: raster.density });
      } catch {
        return pins;
      }
      if (image.width * image.height !== painted.length) return pins;
      const { data } = image;
      shows = new Map();
      for (let i = 0, p = 0; i < painted.length; i++, p += 4) {
        if (data[p + 3] !== 255) continue;
        const element =
          markerIndex(data[p] as number, data[p + 1] as number, data[p + 2] as number) -
          slots.length;
        if (!elements.has(element)) continue;
        let bySlot = shows.get(element);
        if (!bySlot) shows.set(element, (bySlot = new Map()));
        const slot = painted[i] as number;
        const seen = bySlot.get(slot) ?? { all: 0, canvas: 0 };
        seen.all++;
        if (onCanvas[i]) seen.canvas++;
        bySlot.set(slot, seen);
      }
      const before = excluded.size;
      for (const [element, bySlot] of shows) {
        let total = 0;
        let most = 0;
        for (const [slot, seen] of bySlot) {
          total += seen.all;
          if (slot >= 0) most = Math.max(most, seen.all);
        }
        if (total - most > total * SVG_CANVAS.minShare) excluded.add(element);
      }
      if (excluded.size === before) break;
    }
    for (const [element, bySlot] of shows) {
      if (excluded.has(element)) continue;
      const [slot, seen] = [...bySlot].reduce((a, b) => (b[1].all > a[1].all ? b : a));
      if (!wanted.has(slot) || counts(seen.canvas, seen.all)) continue;
      const kept = paint.pins?.get(element)?.split(';') ?? [];
      if (kept.some((declaration) => declaration.startsWith(`${property}:`))) continue;
      const color = paint.colorOf(slot);
      if (!color) continue;
      const declaration = `${property}:${hex(color)}`;
      const other = pins.get(element);
      pins.set(element, other ? `${other};${declaration}` : declaration);
    }
  }
  return pins;
}
