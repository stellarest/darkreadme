/**
 * Ink on a transparent canvas (SPEC 4.3): which pixels of a dark variant are
 * ink that stands directly on the canvas, and their tone, which has to read
 * on a white page too (`color/canvas.ts`).
 *
 * The decision is made per connected piece of ink. Ink are the pixels whose
 * canvas tone differs from their normal tone, that is, the ones the transform
 * made too light for a white page. The same condition bounds the pieces and
 * selects the pixels to change, so a piece has no seam: where it ends, both
 * tones are the same.
 *
 * A piece stands on the canvas when it borders transparent pixels along more
 * than a trace of its outline. The outline of a box does (canvas outside, box
 * inside); the text in the box does not, and keeps its normal tone, because
 * its background comes with it.
 */

import { type CanvasTone } from '../color/canvas.js';
import { labelComponents } from './morph.js';
import type { RgbaImage } from './pixels.js';

export const CANVAS = {
  /** Alpha below which a pixel is the canvas: the page shows through. */
  alpha: 26,
  /** Alpha from which the page behind a pixel makes no difference. */
  opaque: 250,
  /** Share of its outline along which a piece must border the canvas to stand on it. */
  touch: 0.02,
} as const;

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
  tones: CanvasTone,
  keepsVivid: boolean,
  keep?: Uint8Array,
): CanvasInk {
  const { width, height } = before;
  const n = width * height;
  const s = before.data;
  const d = after.data;
  const where = new Uint8Array(n);
  const tone = new Int32Array(n);
  const cache = new Map<number, number>();
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    if ((d[p + 3] as number) < CANVAS.alpha || (keep && keep[i])) continue;
    const src = ((s[p] as number) << 16) | ((s[p + 1] as number) << 8) | (s[p + 2] as number);
    const out = ((d[p] as number) << 16) | ((d[p + 1] as number) << 8) | (d[p + 2] as number);
    if (src === out) continue;
    const key = src * 0x1000000 + out;
    let toned = cache.get(key);
    if (toned === undefined) {
      const [r, g, b] = tones.rgb8(
        [src >> 16, (src >> 8) & 255, src & 255],
        [out >> 16, (out >> 8) & 255, out & 255],
        keepsVivid,
      );
      toned = (r << 16) | (g << 8) | b;
      cache.set(key, toned);
    }
    if (toned === out) continue;
    where[i] = ON_PANEL;
    tone[i] = toned;
  }

  const { labels, count } = labelComponents(where, width, height, 8);
  /** Per piece: outline pixels, and those of them next to the canvas. */
  const outline = new Int32Array(count + 1);
  const touching = new Int32Array(count + 1);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const l = labels[i] as number;
      if (!l) continue;
      let ends = false;
      let touches = false;
      const look = (j: number) => {
        if (where[j]) return;
        ends = true;
        if ((d[j * 4 + 3] as number) < CANVAS.alpha) touches = true;
      };
      if (x > 0) look(i - 1);
      if (x + 1 < width) look(i + 1);
      if (y > 0) look(i - width);
      if (y + 1 < height) look(i + width);
      if (ends) outline[l]!++;
      if (touches) touching[l]!++;
    }
  }
  let pixels = 0;
  for (let i = 0; i < n; i++) {
    const l = labels[i] as number;
    if (!l || (touching[l] as number) <= CANVAS.touch * (outline[l] as number)) continue;
    where[i] = ON_CANVAS;
    pixels++;
  }
  return { where, tone, pixels };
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
