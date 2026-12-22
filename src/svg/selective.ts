/**
 * The selective SVG transform (SPEC 4.3, "SVG images").
 *
 * Markup alone does not say what an element sits on, so the SVG is rendered
 * and the raster region analysis decides which areas are kept. Which pixels a
 * color slot paints is found by rendering once more with a unique marker
 * color in every slot, without anti-aliasing, and counting the pixels that
 * show a marker exactly. A slot whose pixels lie in kept regions keeps its
 * color, exactly as written; every other slot goes through the base mapping.
 *
 * A slot that paints both kept and mapped areas (one style rule shared by a
 * mark and its wordmark) is split per element: a third rendering, with a
 * marker pinned on every drawing element, tells which element paints which of
 * the slot's pixels, and the elements on the kept side get their original
 * color pinned inline. When that does not work out, the result is marked as a
 * conflict and the classifier skips the image: changing part of a mark is
 * worse than leaving the image alone.
 *
 * When the slots cannot be located reliably the whole SVG goes through the
 * uniform (v1) color function instead: too much of the rendering shows no
 * marker (gradients, patterns, translucent layers), or colors are animated.
 *
 * Either way, what stands on a transparent canvas then takes a tone that
 * reads on a white page too (`canvas.ts`).
 */

import { createBaseMapping } from '../color/base.js';
import type { DarkTransform } from '../color/transform.js';
import type { CanvasInkMask } from '../raster/canvas.js';
import { depthInside, distanceTo } from '../raster/morph.js';
import { measureColorOrder, unorderedPixels, type ColorOrder } from '../raster/order.js';
import { decodeRgba, type RgbaImage } from '../raster/pixels.js';
import { analyzeRegions, type RegionPlan } from '../raster/regions.js';
import { LIGHT_PAGE, type ConversionOptions } from '../raster/transform.js';
import type { SvgEngineMetrics } from '../types.js';
import { evenSvgInk, type SlotPaint } from './canvas.js';
import { hex, marker, markerIndex, MARKER_RENDERING, renderLike } from './markers.js';
import { rasterizeSvg, type SvgRaster } from './render.js';
import { rewriteSvg, type SvgSlot, type SvgUnsafeReason } from './transform.js';

export const SVG_SELECTIVE = {
  /** Share of the visible pixels that must show a marker exactly. */
  located: 0.85,
  /** Pixels this close to the outline of a kept region do not vote. */
  band: 2,
  /**
   * A slot paints both kept and mapped areas when its smaller part has at
   * least this many pixels...
   */
  splitPixels: 32,
  /** ...and this share of all located pixels. */
  splitShare: 0.001,
  /** Largest channel difference between two renderings of an unchanged pixel. */
  sameColor: 2,
  /**
   * Slots that show no marker are looked for one by one, with a rendering
   * each, unless there are more of them than this.
   */
  probes: 8,
} as const;

/** What `engine.conflict` says when a shared color could not be split. */
export const SHARED_COLOR_CONFLICT =
  'one color paints both a kept area and content that would change';

export interface SvgConversion {
  /** The dark variant. Best effort when `unsafe` is not empty. */
  svg: string;
  themed: boolean;
  unsafe: SvgUnsafeReason[];
  /** Which engine produced `svg`, and what the slot analysis found. */
  engine: SvgEngineMetrics;
  /** The rendering the analysis was made on; absent when it was not rendered. */
  raster?: SvgRaster;
  /** The region plan of that rendering, when the selective engine was used. */
  plan?: RegionPlan;
  /** A rendering of `svg` at the size of `raster`, when one was made. */
  variant?: RgbaImage;
  /**
   * The order guard: the color ramps of the rendering and whether `variant`
   * shows them in order. Present once the conversion went through
   * `finishSvg`, when both renderings could be made.
   */
  order?: ColorOrder;
  /** Which pixels each color slot paints, as far as it could be told. */
  paint?: SlotPaint;
  /**
   * The pixels of `variant` that took the tone for ink on a transparent
   * canvas; absent when there are none.
   */
  canvasInk?: CanvasInkMask;
}

/** Why the uniform function is used when the selective transform would fold a scale. */
export const SCALE_FALLBACK = 'the selective transform would scramble a color scale';

/**
 * Convert an SVG: selectively when the slot analysis is reliable, with the
 * uniform color function otherwise, then `finishSvg`. Throws SvgParseError
 * for malformed markup; a rendering failure is not an error (the uniform
 * function needs no rendering).
 */
export async function convertSvg(
  source: string,
  transform: DarkTransform,
  options: ConversionOptions = {},
): Promise<SvgConversion> {
  return finishSvg(source, transform, await convertSvgUnguarded(source, transform), options);
}

/**
 * The second half of the conversion, on the rendered result: ink on a
 * transparent canvas gets the tone that reads on both pages (`canvas.ts`),
 * then the order guard (SPEC 4.3) looks for the color ramps of the original.
 * When the selective transform would fold one (part kept, part mapped) and
 * the image holds no picture, the uniform color function takes over, provided
 * that it keeps the order. Otherwise the conversion comes back with
 * `order.scrambled` set, and the classifier skips the image.
 */
export async function finishSvg(
  source: string,
  transform: DarkTransform,
  conversion: SvgConversion,
  options: ConversionOptions = {},
): Promise<SvgConversion> {
  const { raster, plan } = conversion;
  if (!raster || conversion.themed || conversion.unsafe.length > 0) return conversion;
  const { bg, fg } = transform.options;
  const even = (made: SvgConversion) =>
    options.brightInk ? made : evenSvgInk(source, made, bg, fg);
  const evened = await even(conversion);
  const variant = evened.variant ?? (await renderLike(evened.svg, raster));
  if (!variant) return evened;
  const selective = conversion.engine.engine === 'selective' && plan !== undefined;
  const order = measureColorOrder(
    raster.image,
    variant,
    LIGHT_PAGE,
    bg,
    selective ? unorderedPixels(plan) : undefined,
  );
  const guarded = { ...evened, variant, order };
  if (!order.scrambled || !selective || plan.stats.pictures > 0) return guarded;
  const uniform = rewriteSvg(source, (rgb) => transform.rgb8(rgb[0], rgb[1], rgb[2]));
  const inverted = await even({
    svg: uniform.svg,
    themed: false,
    unsafe: [],
    engine: { ...conversion.engine, engine: 'uniform', fallback: SCALE_FALLBACK },
    raster,
    plan,
    ...(conversion.paint
      ? { paint: uniformPaint(uniform.slots, transform, conversion.paint) }
      : {}),
  });
  const invertedVariant = inverted.variant ?? (await renderLike(inverted.svg, raster));
  if (!invertedVariant) return guarded;
  const invertedOrder = measureColorOrder(raster.image, invertedVariant, LIGHT_PAGE, bg);
  if (invertedOrder.scrambled) return guarded;
  return { ...inverted, variant: invertedVariant, order: invertedOrder };
}

/** What the slots paint when every color goes through the uniform function. */
const uniformPaint = (
  slots: SvgSlot[],
  transform: DarkTransform,
  located: Pick<SlotPaint, 'painted' | 'blended'> = {},
): SlotPaint => ({
  slots,
  ...(located.painted ? { painted: located.painted } : {}),
  ...(located.blended ? { blended: located.blended } : {}),
  colorOf: (k) => {
    const [r, g, b] = (slots[k] as SvgSlot).rgb;
    return transform.rgb8(r, g, b);
  },
});

/**
 * The first half of `convertSvg`: for callers that decide first whether the
 * image converts at all and run `finishSvg` only then.
 */
export async function convertSvgUnguarded(
  source: string,
  transform: DarkTransform,
): Promise<SvgConversion> {
  const uniform = rewriteSvg(source, (rgb) => transform.rgb8(rgb[0], rgb[1], rgb[2]));
  const used = uniform.slots.filter((slot) => slot.used).length;
  const fallback = (reason: string, extra: Partial<SvgConversion> = {}): SvgConversion => ({
    svg: uniform.svg,
    themed: uniform.themed,
    unsafe: uniform.unsafe,
    engine: { slots: used, ...extra.engine, engine: 'uniform', fallback: reason },
    ...(extra.raster ? { raster: extra.raster } : {}),
    paint: uniformPaint(uniform.slots, transform, extra.paint),
  });
  if (uniform.themed) return fallback('adapts to the color scheme itself');
  if (uniform.unsafe.length > 0) return fallback('constructs that cannot be rewritten safely');

  let raster: SvgRaster;
  try {
    raster = await rasterizeSvg(Buffer.from(source, 'utf8'));
  } catch {
    return fallback('could not be rendered');
  }
  if (uniform.animatesColor) return fallback('animated colors', { raster });
  if (used === 0) return fallback('no colors', { raster });

  // Which slot paints which pixels.
  const marked = rewriteSvg(source, (_rgb, slot) => marker(slot), {
    rootAttributes: MARKER_RENDERING,
  });
  let markers;
  try {
    markers = await decodeRgba(Buffer.from(marked.svg, 'utf8'), { density: raster.density });
  } catch {
    return fallback('could not be rendered', { raster });
  }
  const { width, height } = raster.image;
  if (markers.width !== width || markers.height !== height) {
    return fallback('could not be rendered', { raster });
  }
  const n = width * height;
  const slotOf = new Map<number, number>();
  uniform.slots.forEach((slot, k) => {
    if (slot.used) {
      const [r, g, b] = marker(k);
      slotOf.set((r << 16) | (g << 8) | b, k);
    }
  });
  /** Slot painting each pixel, or -1 when the pixel shows no marker exactly. */
  const painted = new Int32Array(n).fill(-1);
  const pixelsOf = new Int32Array(uniform.slots.length);
  let visible = 0;
  let located = 0;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const alpha = markers.data[p + 3] as number;
    if (alpha < 128) continue;
    visible++;
    if (alpha !== 255) continue;
    const slot = slotOf.get(
      ((markers.data[p] as number) << 16) |
        ((markers.data[p + 1] as number) << 8) |
        (markers.data[p + 2] as number),
    );
    if (slot === undefined) continue;
    located++;
    painted[i] = slot;
    pixelsOf[slot]!++;
  }
  const locatedShare = visible > 0 ? Math.round((located / visible) * 1000) / 1000 : 0;
  const found = { slots: used, locatedShare };
  if (locatedShare < SVG_SELECTIVE.located) {
    return fallback('colors could not be located in the rendering', {
      raster,
      engine: { engine: 'uniform', ...found },
      paint: uniformPaint(uniform.slots, transform, { painted }),
    });
  }

  // A slot that shows its marker nowhere paints through a blend (a group
  // opacity, a gradient) or paints nothing. Where it paints is what changes
  // in the rendering when its marker changes.
  const blended = new Map<number, Int32Array>();
  const hidden: number[] = [];
  uniform.slots.forEach((slot, k) => {
    if (slot.used && pixelsOf[k] === 0) hidden.push(k);
  });
  if (hidden.length <= SVG_SELECTIVE.probes) {
    for (const k of hidden) {
      const probe = rewriteSvg(
        source,
        (_rgb, slot) => {
          const [r, g, b] = marker(slot);
          return slot === k ? [r ^ 255, g ^ 255, b ^ 255] : [r, g, b];
        },
        { rootAttributes: MARKER_RENDERING },
      );
      let image;
      try {
        image = await decodeRgba(Buffer.from(probe.svg, 'utf8'), { density: raster.density });
      } catch {
        continue;
      }
      if (image.width !== width || image.height !== height) continue;
      const pixels: number[] = [];
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        if (
          image.data[p] !== markers.data[p] ||
          image.data[p + 1] !== markers.data[p + 1] ||
          image.data[p + 2] !== markers.data[p + 2]
        ) {
          pixels.push(i);
        }
      }
      if (pixels.length > 0) blended.set(k, Int32Array.from(pixels));
    }
  }

  // Which slots keep their color. Light content lying on a transparent canvas
  // is best kept whole (`canvasIslands`).
  const base = createBaseMapping({ bg: transform.options.bg, fg: transform.options.fg });
  const slots = uniform.slots;
  const split = Math.max(SVG_SELECTIVE.splitPixels, located * SVG_SELECTIVE.splitShare);
  const vote = (plan: RegionPlan): Vote => {
    const kept = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (plan.kind[i]) kept[i] = 1;
    const inside = depthInside(kept, width, height, SVG_SELECTIVE.band + 1);
    const outside = distanceTo(kept, width, height, SVG_SELECTIVE.band + 1);
    const side = new Int8Array(n);
    const inKept = new Int32Array(slots.length);
    const inMapped = new Int32Array(slots.length);
    for (let i = 0; i < n; i++) {
      if ((inside[i] as number) > SVG_SELECTIVE.band) side[i] = 1;
      else if ((outside[i] as number) > SVG_SELECTIVE.band) side[i] = -1;
      const slot = painted[i] as number;
      if (slot < 0) continue;
      if (side[i] === 1) inKept[slot]!++;
      else if (side[i] === -1) inMapped[slot]!++;
    }
    for (const [slot, pixels] of blended) {
      for (const i of pixels) {
        if (side[i] === 1) inKept[slot]!++;
        else if (side[i] === -1) inMapped[slot]!++;
      }
    }
    const keep = new Uint8Array(slots.length);
    const shared: number[] = [];
    for (let k = 0; k < keep.length; k++) {
      const a = inKept[k] as number;
      const b = inMapped[k] as number;
      if (Math.min(a, b) >= split) shared.push(k);
      else if (a > b) keep[k] = 1;
    }
    return { plan, side, keep, shared, inKept };
  };
  const selective = (
    chosen: Vote,
    islands: boolean,
    extra: Partial<SvgEngineMetrics> = {},
    pins: Map<number, string> | null = null,
  ): SvgConversion => {
    let keptSlots = 0;
    slots.forEach((slot, k) => {
      if (slot.used && chosen.keep[k]) keptSlots++;
    });
    const colorOf = (k: number) => {
      if (chosen.keep[k]) return null;
      const [r, g, b] = (slots[k] as SvgSlot).rgb;
      return base.rgb8(r, g, b);
    };
    const rewritten = rewriteSvg(
      source,
      (_rgb, slot) => colorOf(slot),
      pins ? { pin: (element) => pins.get(element) ?? null } : {},
    );
    return {
      svg: rewritten.svg,
      themed: false,
      unsafe: [],
      engine: { engine: 'selective', ...found, keptSlots, canvasIslands: islands, ...extra },
      raster,
      plan: chosen.plan,
      paint: { slots, painted, blended, colorOf, ...(pins ? { pins } : {}) },
    };
  };

  const whole = vote(analyzeRegions(raster.image, base, { canvasIslands: true }));
  if (whole.shared.length === 0) return selective(whole, true);

  // A color is shared between kept content and content that changes. When
  // the kept content is nothing but that color (a halftone whose dense part
  // happens to form an island), there is no mark to protect: the plain raster
  // rules decide. They must not be used to give up a mark that has colors of
  // its own, though: those would all change.
  const plain = vote(analyzeRegions(raster.image, base));
  const givesUpAMark = slots.some(
    (slot, k) =>
      slot.used &&
      whole.keep[k] === 1 &&
      (whole.inKept[k] as number) >= split &&
      plain.keep[k] === 0 &&
      !plain.shared.includes(k),
  );
  if (plain.shared.length === 0 && !givesUpAMark) return selective(plain, false);

  // Split the shared slots per element.
  const pins = await pinKeptElements(source, slots, painted, whole, split, raster.density);
  if (pins) {
    const result = selective(
      whole,
      true,
      { sharedSlots: whole.shared.length, pinned: pins.size },
      pins,
    );
    // The proof: nothing inside a kept region may have changed.
    const variant = await renderLike(result.svg, raster);
    if (variant && changedInside(raster.image, variant, whole.side) < split) {
      return { ...result, variant };
    }
  }

  // No safe split. The best effort (for a forced conversion) is what the
  // plain rules or the uniform function make of it; the classifier skips.
  if (plain.shared.length === 0) {
    return selective(plain, false, { conflict: SHARED_COLOR_CONFLICT });
  }
  return fallback('a color paints both kept and mapped areas', {
    raster,
    engine: { engine: 'uniform', ...found, conflict: SHARED_COLOR_CONFLICT },
    paint: uniformPaint(uniform.slots, transform, { painted, blended }),
  });
}

/** What the slots of an SVG paint, measured against one region plan. */
interface Vote {
  plan: RegionPlan;
  /** Per pixel: 1 well inside a kept region, -1 well outside all, 0 near an outline. */
  side: Int8Array;
  /** Per slot: 1 when the slot keeps its color. Shared slots do not. */
  keep: Uint8Array;
  /** Slots that paint both sides to a substantial degree. */
  shared: number[];
  /** Per slot: pixels well inside kept regions. */
  inKept: Int32Array;
}

/** Pixels well inside the kept regions that differ between two renderings. */
function changedInside(before: RgbaImage, after: RgbaImage, side: Int8Array): number {
  let changed = 0;
  for (let i = 0, p = 0; i < side.length; i++, p += 4) {
    if (side[i] !== 1) continue;
    for (let c = 0; c < 4; c++) {
      if (
        Math.abs((before.data[p + c] as number) - (after.data[p + c] as number)) >
        SVG_SELECTIVE.sameColor
      ) {
        changed++;
        break;
      }
    }
  }
  return changed;
}

/**
 * Split the shared slots per element: which drawing elements paint the kept
 * part of a shared slot, and so must have the slot's original color pinned.
 * Returns the declarations to pin by element number, or null when the slots
 * cannot be split safely (an element that itself lies on both sides, kept
 * pixels that no element accounts for, a color that is not a plain fill or
 * stroke).
 */
async function pinKeptElements(
  source: string,
  slots: SvgSlot[],
  painted: Int32Array,
  vote: Vote,
  split: number,
  density: number,
): Promise<Map<number, string> | null> {
  const shared = new Set(vote.shared);
  const properties = new Set<string>();
  for (const k of shared) {
    const slot = slots[k] as SvgSlot;
    if (slot.translucent || (slot.property !== 'fill' && slot.property !== 'stroke')) return null;
    properties.add(slot.property);
  }
  // A marker per drawing element and property, numbered after the slots.
  const order = ['fill', 'stroke'].filter((property) => properties.has(property));
  const markerOf = (element: number, property: number) =>
    marker(slots.length + element * order.length + property);
  const elements = new Set<number>();
  const marked = rewriteSvg(source, (_rgb, slot) => marker(slot), {
    rootAttributes: MARKER_RENDERING,
    pin: (element) => {
      elements.add(element);
      return order.map((property, k) => `${property}:${hex(markerOf(element, k))}`).join(';');
    },
  });
  let markers;
  try {
    markers = await decodeRgba(Buffer.from(marked.svg, 'utf8'), { density });
  } catch {
    return null;
  }
  const n = painted.length;
  if (markers.width * markers.height !== n) return null;

  /** Kept and mapped pixels of every (slot, element) pair, by key. */
  const pairs = new Map<number, { slot: number; element: number; kept: number; mapped: number }>();
  const stray = new Int32Array(slots.length);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const slot = painted[i] as number;
    if (slot < 0 || !shared.has(slot) || vote.side[i] === 0) continue;
    // Undo the marker: which element and property shows here.
    const v =
      markerIndex(
        markers.data[p] as number,
        markers.data[p + 1] as number,
        markers.data[p + 2] as number,
      ) - slots.length;
    const element = Math.floor(v / order.length);
    const property = order[v - element * order.length];
    if (
      (markers.data[p + 3] as number) !== 255 ||
      !elements.has(element) ||
      property !== slots[slot]?.property
    ) {
      if (vote.side[i] === 1) stray[slot]!++;
      continue;
    }
    const key = element * slots.length + slot;
    let pair = pairs.get(key);
    if (!pair) pairs.set(key, (pair = { slot, element, kept: 0, mapped: 0 }));
    if (vote.side[i] === 1) pair.kept++;
    else pair.mapped++;
  }
  for (const k of shared) if ((stray[k] as number) >= split) return null;
  const pins = new Map<number, string>();
  for (const pair of pairs.values()) {
    if (Math.min(pair.kept, pair.mapped) >= split) return null;
    if (pair.kept <= pair.mapped) continue;
    const slot = slots[pair.slot] as SvgSlot;
    const declaration = `${slot.property}:${hex(slot.rgb)}`;
    const before = pins.get(pair.element);
    pins.set(pair.element, before ? `${before};${declaration}` : declaration);
  }
  return pins;
}
