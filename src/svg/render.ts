/** Rasterizing an SVG for analysis. */

import sharp from 'sharp';
import { decodeRgba, type RgbaImage } from '../raster/pixels.js';

export interface SvgRaster {
  image: RgbaImage;
  /** Size of the SVG itself, in CSS pixels. */
  width: number;
  height: number;
  /** The density the image was rendered at; the same density gives the same size. */
  density: number;
}

/** Rasterize an SVG for analysis at a size where its structure is measurable. */
export async function rasterizeSvg(
  source: Buffer,
  minSide = 256,
  maxSide = 1024,
): Promise<SvgRaster> {
  const meta = await sharp(source).metadata();
  const longest = Math.max(meta.width ?? 0, meta.height ?? 0);
  if (!longest) throw new Error('SVG has no size');
  const target = Math.min(maxSide, Math.max(minSide, longest));
  const density = Math.min(2400, Math.max(1, (72 * target) / longest));
  return {
    image: await decodeRgba(source, { density }),
    width: meta.width ?? 0,
    height: meta.height ?? 0,
    density,
  };
}
