/**
 * Ink on a transparent canvas (SPEC 4.3): which pixels of a dark variant are
 * ink that stands directly on the canvas, and their tone. Two rules, each a
 * function of the color alone, say what the tone is:
 *
 * - ink that the transform made too light has to read on a white page too
 *   (`color/canvas.ts`);
 * - ink that reads on the dark page as it is, is not made darker
 *   (`color/readable.ts`).
 *
 * Where a rule applies is decided per connected piece of ink, for each rule
 * by itself. Its ink are the pixels whose tone it changes. The same condition
 * bounds the pieces and selects the pixels to change, so a piece has no seam:
 * where it ends, both tones are the same.
 *
 * A piece stands on the canvas when it borders transparent pixels along more
 * than a trace of its outline. The outline of a box does (canvas outside, box
 * inside); the text in the box does not, and keeps its normal tone, because
 * its background comes with it.
 *
 * A box in a middle tone with dark text on it is not ink, although it borders
 * the canvas: its text turns light, and would be hard to read on a box that
 * stays as light as it was. The second rule leaves such a piece alone.
 */

import { createCanvasTone, type CanvasTone } from '../color/canvas.js';
import { createReadableTone, type ReadableTone } from '../color/readable.js';
import { relativeLuminance8 } from '../color/oklab.js';
import type { Rgb8 } from '../color/transform.js';
import { distanceTo, labelComponents } from './morph.js';
import type { RgbaImage } from './pixels.js';

export const CANVAS = {
  /** Alpha below which a pixel is the canvas: the page shows through. */
  alpha: 26,
  /** Alpha from which the page behind a pixel makes no difference. */
  opaque: 250,
  /** Share of its outline along which a piece must border the canvas to stand on it. */
  touch: 0.02,
  /**
   * A piece of ink that reads as it is has a pixel of at least this alpha.
   * One without is a faint edge: the page would show through it either way.
   */
  solid: 128,
  /**
   * What a piece encloses is text on it, not a neighbor, when it is this close
   * (in pixels) and has this contrast against the piece...
   */
  contentReach: 3,
  contentContrast: 3,
  /**
   * ...and the piece is a box, not ink, when a tone would take that contrast
   * from this many pixels, this share of them, and this share of its area.
   */
  contentPixels: 16,
  contentLost: 0.25,
  contentArea: 0.01,
} as const;

/** The rules for the tone of ink on the canvas; null when one does not apply. */
export interface InkTones {
  /** Ink that would be too light for a white page. */
  canvas: CanvasTone | null;
  /** Ink that reads on the dark page as it is. */
  readable: ReadableTone | null;
  /** The normal tones come from the base mapping, which keeps vivid colors. */
  keepsVivid: boolean;
}

/** What an author, or a test, may switch off. */
export interface InkOptions {
  /**
   * `--bright-ink`: ink on a transparent canvas takes the full foreground
   * color, although it does not read on a light page. Default false.
   */
  brightInk?: boolean;
  /**
   * Development aid: `false` inverts ink that already reads on the dark page
   * like all other ink. Default true.
   */
  readableInk?: boolean;
}

/** The rules for a conversion that turns the color `src` into `normal(src)`. */
export function createInkTones(
  bg: Rgb8,
  fg: Rgb8,
  normal: (src: Rgb8) => Rgb8,
  keepsVivid: boolean,
  options: InkOptions = {},
): InkTones {
  const canvas = options.brightInk ? null : createCanvasTone(bg, fg);
  const toneOf = (src: Rgb8): Rgb8 => {
    const out = normal(src);
    return canvas ? canvas.rgb8(src, out, keepsVivid) : out;
  };
  const readable = options.readableInk === false ? null : createReadableTone(bg, fg, toneOf);
  return { canvas, readable, keepsVivid };
}

/** Does the image have a transparent canvas at all? */
export function hasCanvas(image: RgbaImage): boolean {
  const { data } = image;
  for (let p = 3; p < data.length; p += 4) if ((data[p] as number) < CANVAS.alpha) return true;
  return false;
}

/**
 * Does the page show through anywhere, be it through a translucent panel? If
 * not, the image looks the same on every page.
 */
export function showsPage(image: RgbaImage): boolean {
  const { data } = image;
  for (let p = 3; p < data.length; p += 4) if ((data[p] as number) < CANVAS.opaque) return true;
  return false;
}

/** What a pixel of `CanvasInk.where` is. */
export const ON_PANEL = 1;
export const ON_CANVAS = 2;

export interface CanvasInk {
  /** Per pixel: 0 no ink, ON_PANEL or ON_CANVAS. */
  where: Uint8Array;
  /** Per pixel: the canvas tone of ink, packed as 0xRRGGBB. */
  tone: Int32Array;
  /** Per pixel: 1 where the tone is that of ink that reads as it is. */
  reads: Uint8Array;
  /** Pixels of ink that stands on the canvas. */
  pixels: number;
}

/**
 * Pixels that took the canvas tone, for the contrast guard: ON_CANVAS for ink
 * that stands on the canvas, ON_PANEL for ink on a panel that had to go with
 * it (in an SVG, a color that both share), 0 for all others.
 */
export type CanvasInkMask = Uint8Array;

/**
 * Find the ink of a dark variant (`after`, made from `before`) and tell the
 * ink on the canvas from the ink on a panel. Pixels marked in `keep` are not
 * ink, and neither are pixels the transform left as they were.
 */
export function locateCanvasInk(
  before: RgbaImage,
  after: RgbaImage,
  tones: InkTones,
  keep?: Uint8Array,
): CanvasInk {
  const { width, height } = before;
  const n = width * height;
  const s = before.data;
  const d = after.data;
  /** The ink of either rule, and its tone: `canvas` first, `readable` from there. */
  const light = new Uint8Array(n);
  const reads = new Uint8Array(n);
  const tone = new Int32Array(n);
  const own = new Int32Array(n);
  let anyReads = false;
  const cache = new Map<number, number>();
  const ownCache = new Map<number, number>();
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    if ((d[p + 3] as number) < CANVAS.alpha || (keep && keep[i])) continue;
    const src = ((s[p] as number) << 16) | ((s[p + 1] as number) << 8) | (s[p + 2] as number);
    const out = ((d[p] as number) << 16) | ((d[p + 1] as number) << 8) | (d[p + 2] as number);
    if (src === out) continue;
    const key = src * 0x1000000 + out;
    let toned = cache.get(key);
    let read = ownCache.get(key);
    if (toned === undefined || read === undefined) {
      const from = unpack(src);
      const normal = unpack(out);
      const even = tones.canvas ? tones.canvas.rgb8(from, normal, tones.keepsVivid) : normal;
      toned = pack(even);
      read = tones.readable ? pack(tones.readable.rgb8(from, even)) : toned;
      cache.set(key, toned);
      ownCache.set(key, read);
    }
    tone[i] = toned;
    own[i] = read;
    if (toned !== out) light[i] = 1;
    if (read !== toned) {
      reads[i] = 1;
      anyReads = true;
    }
  }

  const where = new Uint8Array(n);
  let pixels = 0;
  const onCanvas = piecesOnCanvas(light, d, width, height);
  for (let i = 0; i < n; i++) {
    if (!light[i]) continue;
    where[i] = onCanvas[i] ? ON_CANVAS : ON_PANEL;
    if (onCanvas[i]) pixels++;
  }
  if (!anyReads) return { where, tone, reads, pixels };

  const pieces = piecesOnCanvas(reads, d, width, height, CANVAS.solid);
  dropBoxes(before, after, { where, tone }, pieces, own);
  for (let i = 0; i < n; i++) {
    if (!reads[i]) continue;
    if (!pieces[i]) {
      reads[i] = 0;
      where[i] ||= ON_PANEL;
      continue;
    }
    if (where[i] !== ON_CANVAS) pixels++;
    where[i] = ON_CANVAS;
    tone[i] = own[i] as number;
  }
  return { where, tone, reads, pixels };
}

const pack = (c: Rgb8) => (c[0] << 16) | (c[1] << 8) | c[2];
const unpack = (c: number): Rgb8 => [c >> 16, (c >> 8) & 255, c & 255];

/**
 * The label of every pixel whose piece of the mask stands on the canvas and
 * has a pixel of the alpha `solid`; 0 elsewhere.
 */
function piecesOnCanvas(
  mask: Uint8Array,
  data: Uint8Array,
  width: number,
  height: number,
  solid = 0,
): Int32Array {
  const { labels, count } = labelComponents(mask, width, height, 8);
  /** Per piece: outline pixels, and those of them next to the canvas. */
  const outline = new Int32Array(count + 1);
  const touching = new Int32Array(count + 1);
  const firm = new Uint8Array(count + 1);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const l = labels[i] as number;
      if (!l) continue;
      if ((data[i * 4 + 3] as number) >= solid) firm[l] = 1;
      let ends = false;
      let touches = false;
      const look = (j: number) => {
        if (mask[j]) return;
        ends = true;
        if ((data[j * 4 + 3] as number) < CANVAS.alpha) touches = true;
      };
      if (x > 0) look(i - 1);
      if (x + 1 < width) look(i + 1);
      if (y > 0) look(i - width);
      if (y + 1 < height) look(i + width);
      if (ends) outline[l]!++;
      if (touches) touching[l]!++;
    }
  }
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i] as number;
    if (l && (!firm[l] || (touching[l] as number) <= CANVAS.touch * (outline[l] as number)))
      labels[i] = 0;
  }
  return labels;
}

/**
 * Drop from `pieces` (labels, in place) the ones that are boxes: with their
 * tone in `own`, the text they enclose would lose the contrast it has with
 * their tone in `ink`.
 */
function dropBoxes(
  before: RgbaImage,
  after: RgbaImage,
  ink: Pick<CanvasInk, 'where' | 'tone'>,
  pieces: Int32Array,
  own: Int32Array,
): void {
  const { width, height } = before;
  const n = pieces.length;
  // What the pieces enclose: visible pixels that no way over visible pixels
  // leads from to the canvas or the edge of the image.
  const mask = new Uint8Array(n);
  const rest = new Uint8Array(n);
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (pieces[i]) mask[i] = 1;
    else if ((after.data[i * 4 + 3] as number) >= CANVAS.alpha) rest[i] = 1;
    if ((pieces[i] as number) > count) count = pieces[i] as number;
  }
  const parts = labelComponents(rest, width, height, 4);
  if (parts.count === 0) return;
  const open = new Uint8Array(parts.count + 1);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const l = parts.labels[i] as number;
      if (!l || open[l]) continue;
      const canvas = (j: number) => !rest[j] && !mask[j];
      if (
        x === 0 ||
        y === 0 ||
        x === width - 1 ||
        y === height - 1 ||
        canvas(i - 1) ||
        canvas(i + 1) ||
        canvas(i - width) ||
        canvas(i + width)
      )
        open[l] = 1;
    }
  }
  const luminanceOf = (data: Uint8Array, i: number) =>
    relativeLuminance8(data[i * 4] as number, data[i * 4 + 1] as number, data[i * 4 + 2] as number);
  const luminanceAs = (packed: number) =>
    relativeLuminance8(packed >> 16, (packed >> 8) & 255, packed & 255);
  /** The luminance of a pixel without the tone in question. */
  const luminanceNow = (i: number) =>
    ink.where[i] === ON_CANVAS ? luminanceAs(ink.tone[i] as number) : luminanceOf(after.data, i);
  const contrast = (a: number, b: number) =>
    a > b ? (a + 0.05) / (b + 0.05) : (b + 0.05) / (a + 0.05);

  // Mean luminance of every piece: in the original, now, and with its own tone.
  const area = new Int32Array(count + 1);
  const was = new Float64Array(count + 1);
  const now = new Float64Array(count + 1);
  const then = new Float64Array(count + 1);
  for (let i = 0; i < n; i++) {
    const l = pieces[i] as number;
    if (!l) continue;
    area[l]!++;
    was[l]! += luminanceOf(before.data, i);
    now[l]! += luminanceNow(i);
    then[l]! += luminanceAs(own[i] as number);
  }
  for (let l = 1; l <= count; l++) {
    if (!area[l]) continue;
    was[l]! /= area[l] as number;
    now[l]! /= area[l] as number;
    then[l]! /= area[l] as number;
  }
  const reach = CANVAS.contentReach;
  const near = distanceTo(mask, width, height, reach + 1);
  const content = new Int32Array(count + 1);
  const lost = new Int32Array(count + 1);
  for (let i = 0; i < n; i++) {
    const part = parts.labels[i] as number;
    if (!part || open[part] || (near[i] as number) > reach) continue;
    const l = nearest(pieces, i, near[i] as number, width, height);
    if (contrast(luminanceOf(before.data, i), was[l] as number) < CANVAS.contentContrast) continue;
    content[l]!++;
    const y = luminanceNow(i);
    if (
      contrast(y, now[l] as number) >= CANVAS.contentContrast &&
      contrast(y, then[l] as number) < CANVAS.contentContrast
    )
      lost[l]!++;
  }
  const box = new Uint8Array(count + 1);
  let any = false;
  for (let l = 1; l <= count; l++) {
    const pixels = lost[l] as number;
    if (
      pixels < CANVAS.contentPixels ||
      pixels < CANVAS.contentLost * (content[l] as number) ||
      pixels < CANVAS.contentArea * (area[l] as number)
    )
      continue;
    box[l] = 1;
    any = true;
  }
  if (any) for (let i = 0; i < n; i++) if (box[pieces[i] as number]) pieces[i] = 0;
}

/** The first label found on the square of radius `r` around pixel `i`. */
function nearest(labels: Int32Array, i: number, r: number, width: number, height: number): number {
  const x = i % width;
  const y = (i - x) / width;
  for (let ny = Math.max(0, y - r); ny <= Math.min(height - 1, y + r); ny++) {
    for (let nx = Math.max(0, x - r); nx <= Math.min(width - 1, x + r); nx++) {
      const l = labels[ny * width + nx] as number;
      if (l) return l;
    }
  }
  return 0;
}

/**
 * Give the ink on the canvas its tone, in place, and return the pixels that
 * changed. Alpha is never written.
 */
export function applyCanvasInk(after: RgbaImage, ink: CanvasInk): CanvasInkMask {
  const { data } = after;
  const changed = new Uint8Array(ink.where.length);
  for (let i = 0, p = 0; i < ink.where.length; i++, p += 4) {
    if (ink.where[i] !== ON_CANVAS) continue;
    changed[i] = ON_CANVAS;
    const out = ink.tone[i] as number;
    data[p] = out >> 16;
    data[p + 1] = (out >> 8) & 255;
    data[p + 2] = out & 255;
  }
  return changed;
}
