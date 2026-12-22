/**
 * Finding out which part of the markup paints a pixel: every color slot (or
 * every element) is rendered in a marker color of its own, without
 * anti-aliasing, and the marker that shows at a pixel names what painted it.
 */

import { decodeRgba, type RgbaImage } from '../raster/pixels.js';
import type { SvgRaster } from './render.js';

type Rgb = readonly [number, number, number];

/** Root attributes that make the renderer paint every marker color exactly. */
export const MARKER_RENDERING = {
  'shape-rendering': 'crispEdges',
  'text-rendering': 'optimizeSpeed',
};

const MARKER = 0x9e3779;
/** The inverse of MARKER modulo 2^24: `(v * MARKER * MARKER_INVERSE) & 0xffffff === v`. */
const MARKER_INVERSE = (() => {
  // Newton iteration for the inverse of an odd number modulo a power of two.
  let x = MARKER;
  for (let k = 0; k < 5; k++) x = Math.imul(x, 2 - Math.imul(MARKER, x));
  return x & 0xffffff;
})();

/** The marker color of a number: unique for every number, never black. */
export function marker(index: number): [number, number, number] {
  // Multiplying by an odd constant is a bijection on 24 bits.
  const v = Math.imul(index + 1, MARKER) & 0xffffff;
  return [v >> 16, (v >> 8) & 255, v & 255];
}

/** The number whose marker color this is. */
export const markerIndex = (r: number, g: number, b: number): number =>
  (Math.imul((r << 16) | (g << 8) | b, MARKER_INVERSE) & 0xffffff) - 1;

export const hex = (rgb: Rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');

/** Render a rewritten SVG at the size of the analysis rendering, or null. */
export async function renderLike(svg: string, raster: SvgRaster): Promise<RgbaImage | null> {
  try {
    const image = await decodeRgba(Buffer.from(svg, 'utf8'), { density: raster.density });
    return image.width === raster.image.width && image.height === raster.image.height
      ? image
      : null;
  } catch {
    return null;
  }
}
