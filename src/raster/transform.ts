/**
 * Raster transform: decode, run every pixel through the color function,
 * re-encode in the input's format and dimensions.
 */

import sharp from 'sharp';
import type { DarkTransform } from '../color/transform.js';
import { decodeRgba, type RgbaImage } from './pixels.js';
import { probeRaster, type RasterInfo } from './probe.js';

export const RASTER_OUTPUT_FORMATS = ['png', 'jpeg', 'webp'] as const;
export type RasterOutputFormat = (typeof RASTER_OUTPUT_FORMATS)[number];

export interface RasterResult {
  data: Buffer;
  format: RasterOutputFormat;
  width: number;
  height: number;
}

export class UnsupportedImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedImageError';
  }
}

/**
 * Map the RGB of every pixel in place; alpha bytes are never written.
 * Identical colors are computed once, so flat graphics cost little.
 */
export function transformPixels(image: RgbaImage, transform: DarkTransform): void {
  const { data } = image;
  const cache = new Map<number, number>();
  for (let i = 0; i < data.length; i += 4) {
    const key =
      ((data[i] as number) << 16) | ((data[i + 1] as number) << 8) | (data[i + 2] as number);
    let out = cache.get(key);
    if (out === undefined) {
      const [r, g, b] = transform.rgb8(
        data[i] as number,
        data[i + 1] as number,
        data[i + 2] as number,
      );
      out = (r << 16) | (g << 8) | b;
      cache.set(key, out);
    }
    data[i] = out >> 16;
    data[i + 1] = (out >> 8) & 255;
    data[i + 2] = out & 255;
  }
}

function countColors(data: Buffer, limit: number): number {
  const seen = new Set<number>();
  for (let i = 0; i < data.length; i += 4) {
    seen.add(data.readUInt32LE(i));
    if (seen.size > limit) return seen.size;
  }
  return seen.size;
}

function dropAlpha(image: RgbaImage): Buffer {
  const out = Buffer.allocUnsafe(image.width * image.height * 3);
  for (let i = 0, j = 0; i < image.data.length; i += 4, j += 3) {
    out[j] = image.data[i] as number;
    out[j + 1] = image.data[i + 1] as number;
    out[j + 2] = image.data[i + 2] as number;
  }
  return out;
}

function rawInput(image: RgbaImage, keepAlpha: boolean) {
  return keepAlpha
    ? sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } })
    : sharp(dropAlpha(image), { raw: { width: image.width, height: image.height, channels: 3 } });
}

/**
 * PNG output, losslessly, as small as the encoder manages: an indexed PNG when
 * the image has at most 256 colors (verified pixel-exact, otherwise discarded),
 * else truecolor with whichever row filtering compresses better.
 */
async function encodePng(image: RgbaImage, keepAlpha: boolean): Promise<Buffer> {
  const candidates: Buffer[] = [];
  for (const adaptiveFiltering of [false, true]) {
    candidates.push(
      await rawInput(image, keepAlpha).png({ compressionLevel: 9, adaptiveFiltering }).toBuffer(),
    );
  }
  const colors = countColors(image.data, 256);
  if (colors <= 256) {
    const indexed = await rawInput(image, keepAlpha)
      .png({
        palette: true,
        colours: Math.max(2, colors),
        quality: 100,
        dither: 0,
        effort: 10,
        compressionLevel: 9,
      })
      .toBuffer();
    const check = await sharp(indexed).ensureAlpha().raw().toBuffer();
    if (check.equals(image.data)) candidates.push(indexed);
  }
  return candidates.reduce((best, c) => (c.length < best.length ? c : best));
}

async function encode(image: RgbaImage, info: RasterInfo, sourceBytes: number): Promise<Buffer> {
  switch (info.format as RasterOutputFormat) {
    case 'png':
      return encodePng(image, info.hasAlpha);
    case 'jpeg': {
      // 4:4:4 keeps colored edges of diagrams from smearing. Start at a
      // quality that keeps second-generation loss small and step down only
      // while the variant is much larger than its source.
      let out = Buffer.alloc(0);
      for (const quality of [92, 88, 84, 80]) {
        out = await rawInput(image, false).jpeg({ quality, chromaSubsampling: '4:4:4' }).toBuffer();
        if (out.length <= sourceBytes * 1.25) break;
      }
      return out;
    }
    case 'webp':
      return info.webpLossless
        ? rawInput(image, info.hasAlpha).webp({ lossless: true, effort: 6 }).toBuffer()
        : rawInput(image, info.hasAlpha)
            .webp({ quality: 90, alphaQuality: 100, effort: 6 })
            .toBuffer();
  }
}

/**
 * Produce the dark variant of a PNG, JPEG or static WebP file.
 * Throws UnsupportedImageError for animated or other-format inputs.
 */
export async function transformRaster(
  input: Buffer,
  transform: DarkTransform,
): Promise<RasterResult> {
  const info = await probeRaster(input);
  if (!(RASTER_OUTPUT_FORMATS as readonly string[]).includes(info.format)) {
    throw new UnsupportedImageError(`unsupported raster format: ${info.format}`);
  }
  if (info.animated) throw new UnsupportedImageError('animated images are not supported');
  const image = await decodeRgba(input);
  transformPixels(image, transform);
  const data = await encode(image, info, input.length);
  return {
    data,
    format: info.format as RasterOutputFormat,
    width: image.width,
    height: image.height,
  };
}
