/**
 * The contrast guard (SPEC 4.2): compares an image with its dark variant and
 * says how much of what was clearly visible on the light page is no longer
 * visible on the dark page.
 *
 * "Clearly visible" is a strong edge: two neighboring pixels whose contrast
 * ratio (WCAG relative luminance, the image composited over the page) is at
 * least `strong`. Such an edge is lost when the variant has no edge of at
 * least `visible` contrast at that place or within `reach` pixels of it.
 *
 * The same test on the light page (`darkPage` set to white) says what a variant
 * with a transparent canvas loses when it is shown there (SPEC 4.3).
 *
 * Not counted, because the transform leaves them alone or changes them on
 * purpose: edges of pixels in kept regions (a kept region keeps its own
 * colors, and what is kept is readable on a dark page by construction), of
 * the fringe re-blended around a kept region, and of suppressed shadows.
 *
 * Ink on a transparent canvas takes a middle tone (`canvas.ts`), which a
 * vivid fill may share. Two cases have to be told apart, kept region or not:
 *
 * - The outline of a box has the page on its other side. When it takes on the
 *   tone of the box, nothing is lost as long as the stroke shows against the
 *   page: going straight across the stroke, the page follows within `outline`
 *   pixels, with a visible edge. The outlines of boxes stacked behind the
 *   first one may lie in between, each as close to the last.
 * - A line that crosses the box, or text on it, has the box on both sides.
 *   When it takes on the tone of the box, it is gone. That is a loss, even on
 *   a kept region: the ink changed, not the region.
 */

import type { Rgb8 } from '../color/transform.js';
import { CANVAS, ON_CANVAS } from './canvas.js';
import type { RgbaImage } from './pixels.js';
import type { RegionPlan } from './regions.js';

export const GUARD = {
  /** Contrast ratio from which an edge of the original counts as strong. */
  strong: 3,
  /** Contrast ratio below which an edge of the variant is not visible. */
  visible: 1.5,
  /** How far from its place a surviving edge may lie, in pixels. */
  reach: 2,
  /** Fewer strong edges than this say nothing about the image. */
  minEdges: 64,
  /**
   * An outline standing on the canvas: the page, or the outline of a box
   * stacked behind, follows within this many pixels of the stroke...
   */
  outline: 8,
  /** ...and the page after at most this many strokes. */
  stacked: 3,
} as const;

export interface ContrastLoss {
  /** Strong edges of the original that were examined. */
  strongEdges: number;
  /** ...of which the variant shows nothing. */
  lostEdges: number;
  /** lostEdges / strongEdges; 0 when there are too few edges to judge. */
  lostShare: number;
}

// Linear-light value of every 8-bit sRGB channel value.
const LINEAR = new Float32Array(256);
for (let v = 0; v < 256; v++) {
  const c = v / 255;
  LINEAR[v] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const luminanceOf = (r: number, g: number, b: number) =>
  0.2126 * (LINEAR[r] as number) + 0.7152 * (LINEAR[g] as number) + 0.0722 * (LINEAR[b] as number);

/**
 * Relative luminance of every pixel plus 0.05, the image composited over
 * `page` in encoded sRGB, the way browsers do.
 */
export function luminance(image: RgbaImage, page: Rgb8): Float32Array {
  const { data } = image;
  const n = image.width * image.height;
  const out = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const a = data[p + 3] as number;
    let r = data[p] as number;
    let g = data[p + 1] as number;
    let b = data[p + 2] as number;
    if (a < 255) {
      r = Math.round((r * a + page[0] * (255 - a)) / 255);
      g = Math.round((g * a + page[1] * (255 - a)) / 255);
      b = Math.round((b * a + page[2] * (255 - a)) / 255);
    }
    out[i] = luminanceOf(r, g, b) + 0.05;
  }
  return out;
}

/**
 * Measure the strong edges of `before` (on `lightPage`) that `after` (on
 * `darkPage`) no longer shows. Both images have the same size. Edges of
 * pixels marked in `ignore` are not counted, unless one of the two pixels is
 * marked in `canvasInk`: ink that took the tone for a transparent canvas,
 * ON_CANVAS where it stands on the canvas itself.
 */
export function measureContrastLoss(
  before: RgbaImage,
  after: RgbaImage,
  lightPage: Rgb8,
  darkPage: Rgb8,
  ignore?: Uint8Array,
  canvasInk?: Uint8Array,
): ContrastLoss {
  const { width, height } = before;
  if (after.width !== width || after.height !== height) {
    throw new Error('contrast guard: images differ in size');
  }
  const n = width * height;
  const y0 = luminance(before, lightPage);
  const y1 = luminance(after, darkPage);

  // Pixels of the variant that take part in a visible edge.
  const edge = new Uint8Array(n);
  const visible = (i: number, j: number) => {
    const a = y1[i] as number;
    const b = y1[j] as number;
    return (a > b ? a / b : b / a) >= GUARD.visible;
  };
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (x + 1 < width && visible(i, i + 1)) edge[i] = edge[i + 1] = 1;
      if (y + 1 < height && visible(i, i + width)) edge[i] = edge[i + width] = 1;
    }
  }
  // ...spread by the reach (a square, in two passes).
  const near = spread(edge, width, height, GUARD.reach);

  const page = luminanceOf(darkPage[0], darkPage[1], darkPage[2]) + 0.05;
  /**
   * Going from the stroke at pixel `i` in one direction, does the page follow,
   * with a visible edge between the last stroke and the page? The strokes of
   * boxes stacked behind may come first, each within `outline` pixels of the
   * last. The image has `room` more pixels that way; beyond them is the page.
   */
  const reachesPage = (i: number, step: number, room: number) => {
    let stroke = i;
    for (let k = 0, j = i, gap = 0, strokes = 1; ; k++) {
      if (k === room) {
        const y = y1[stroke] as number;
        return (y > page ? y / page : page / y) >= GUARD.visible;
      }
      j += step;
      if ((after.data[j * 4 + 3] as number) < CANVAS.alpha) return near[stroke] === 1;
      if (canvasInk && canvasInk[j] === ON_CANVAS) {
        if (gap > 0 && ++strokes > GUARD.stacked) return false;
        stroke = j;
        gap = 0;
      } else if (++gap > GUARD.outline) return false;
    }
  };
  let strongEdges = 0;
  let lostEdges = 0;
  /** The edge between `i` and the next pixel `j`; how many pixels lie before `i` and behind `j`. */
  const examine = (i: number, j: number, ahead: number, behind: number) => {
    const a = y0[i] as number;
    const b = y0[j] as number;
    if ((a > b ? a / b : b / a) < GUARD.strong) return;
    const inkI = canvasInk ? (canvasInk[i] as number) : 0;
    const inkJ = canvasInk ? (canvasInk[j] as number) : 0;
    if (ignore && (ignore[i] || ignore[j]) && !inkI && !inkJ) return;
    strongEdges++;
    if (near[i] || near[j]) return;
    const step = j - i;
    if (
      (inkI === ON_CANVAS && (reachesPage(i, -step, ahead) || reachesPage(i, step, behind + 1))) ||
      (inkJ === ON_CANVAS && (reachesPage(j, step, behind) || reachesPage(j, -step, ahead + 1)))
    )
      return;
    lostEdges++;
  };
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (x + 1 < width) examine(i, i + 1, x, width - x - 2);
      if (y + 1 < height) examine(i, i + width, y, height - y - 2);
    }
  }
  return {
    strongEdges,
    lostEdges,
    lostShare: strongEdges >= GUARD.minEdges ? lostEdges / strongEdges : 0,
  };
}

/** Dilate a mask by a (2r+1)-square. */
export function spread(mask: Uint8Array, width: number, height: number, r: number): Uint8Array {
  const rows = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let last = -Infinity;
    for (let x = 0; x < width; x++) {
      if (mask[row + x]) last = x;
      if (x - last <= r) rows[row + x] = 1;
    }
    last = Infinity;
    for (let x = width - 1; x >= 0; x--) {
      if (mask[row + x]) last = x;
      if (last - x <= r) rows[row + x] = 1;
    }
  }
  const out = new Uint8Array(mask.length);
  for (let x = 0; x < width; x++) {
    let last = -Infinity;
    for (let y = 0; y < height; y++) {
      if (rows[y * width + x]) last = y;
      if (y - last <= r) out[y * width + x] = 1;
    }
    last = Infinity;
    for (let y = height - 1; y >= 0; y--) {
      if (rows[y * width + x]) last = y;
      if (last - y <= r) out[y * width + x] = 1;
    }
  }
  return out;
}

/** The pixels a region plan keeps or colors explicitly: not the guard's business. */
export function plannedPixels(plan: RegionPlan): Uint8Array {
  const mask = Uint8Array.from(plan.keep);
  for (let k = 0; k < plan.overrides; k++) mask[plan.overrideIndex[k] as number] = 1;
  return mask;
}
