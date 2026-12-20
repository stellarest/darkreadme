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
 * Not counted, because the transform leaves them alone or changes them on
 * purpose: edges of pixels in kept regions (a kept region keeps its own
 * colors, and what is kept is readable on a dark page by construction), of
 * the fringe re-blended around a kept region, and of suppressed shadows.
 */

import type { Rgb8 } from '../color/transform.js';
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
 * pixels marked in `ignore` are not counted.
 */
export function measureContrastLoss(
  before: RgbaImage,
  after: RgbaImage,
  lightPage: Rgb8,
  darkPage: Rgb8,
  ignore?: Uint8Array,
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

  let strongEdges = 0;
  let lostEdges = 0;
  const examine = (i: number, j: number) => {
    const a = y0[i] as number;
    const b = y0[j] as number;
    if ((a > b ? a / b : b / a) < GUARD.strong) return;
    if (ignore && (ignore[i] || ignore[j])) return;
    strongEdges++;
    if (!near[i] && !near[j]) lostEdges++;
  };
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (x + 1 < width) examine(i, i + 1);
      if (y + 1 < height) examine(i, i + width);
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
