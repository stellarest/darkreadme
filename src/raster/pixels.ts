/**
 * Decoding to a canonical in-memory form: 8-bit, non-premultiplied sRGB RGBA,
 * EXIF orientation applied, embedded color profile converted to sRGB.
 * 16-bit, grayscale, palette and CMYK inputs all end up here.
 */

import sharp from 'sharp';

export interface RgbaImage {
  /** width * height * 4 bytes, RGBA, straight (non-premultiplied) alpha. */
  data: Buffer;
  width: number;
  height: number;
}

export interface DecodeOptions {
  /** SVG only: rasterization density in DPI (72 = one CSS px per user unit). */
  density?: number;
}

export async function decodeRgba(input: Buffer, opts: DecodeOptions = {}): Promise<RgbaImage> {
  const { data, info } = await sharp(input, opts.density ? { density: opts.density } : {})
    .rotate()
    .toColourspace('srgb')
    .ensureAlpha()
    .raw({ depth: 'uchar' })
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 4) throw new Error(`unexpected channel count ${info.channels}`);
  return { data, width: info.width, height: info.height };
}
