/** Produce the dark variant of one image, raster or SVG. */

import type { DarkTransform } from './color/transform.js';
import { transformRaster, type RasterOptions } from './raster/transform.js';
import { looksLikeSvg, transformSvg } from './svg/transform.js';

export interface ConvertedImage {
  data: Buffer;
  /** `png`, `jpeg`, `webp` or `svg`. */
  format: string;
}

export const MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
};

/**
 * Convert without consulting the classifier. Throws UnsupportedImageError or
 * SvgParseError when the input cannot be converted at all. An SVG with
 * constructs that cannot be rewritten safely is converted on a best-effort
 * basis; callers that must not emit such files check the classifier first.
 */
export async function convertImage(
  input: Buffer,
  transform: DarkTransform,
  raster: RasterOptions = {},
): Promise<ConvertedImage> {
  if (looksLikeSvg(input.subarray(0, 4096).toString('utf8'))) {
    return {
      data: Buffer.from(transformSvg(input.toString('utf8'), transform).svg, 'utf8'),
      format: 'svg',
    };
  }
  const out = await transformRaster(input, transform, raster);
  return { data: out.data, format: out.format };
}
