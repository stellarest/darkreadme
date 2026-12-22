/** Produce the dark variant of one image, raster or SVG. */

import type { DarkTransform } from './color/transform.js';
import { transformRaster, type RasterOptions } from './raster/transform.js';
import { convertSvg } from './svg/selective.js';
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
 * SvgParseError when the input cannot be converted at all. An SVG goes
 * through the selective transform when its colors can be located reliably
 * and through the uniform color function otherwise; one with constructs that
 * cannot be rewritten safely is converted on a best-effort basis, so callers
 * that must not emit such files check the classifier first.
 */
export async function convertImage(
  input: Buffer,
  transform: DarkTransform,
  options: RasterOptions = {},
): Promise<ConvertedImage> {
  if (looksLikeSvg(input.subarray(0, 4096).toString('utf8'))) {
    const source = input.toString('utf8');
    // `uniform` asks for the v1 color function, for SVG as for rasters.
    const svg =
      options.engine === 'uniform'
        ? transformSvg(source, transform).svg
        : (await convertSvg(source, transform, options)).svg;
    return { data: Buffer.from(svg, 'utf8'), format: 'svg' };
  }
  const out = await transformRaster(input, transform, options);
  return { data: out.data, format: out.format };
}
