/**
 * Cheap inspection of a raster file: container format, size, animation.
 * Format is decided from the bytes, never from the file extension.
 */

import sharp from 'sharp';

export interface RasterInfo {
  /** Container format as detected from content (`png`, `jpeg`, `webp`, `gif`, ...). */
  format: string;
  /** Displayed width and height (EXIF orientation applied). */
  width: number;
  height: number;
  /** More than one frame: animated GIF, APNG or animated WebP. */
  animated: boolean;
  hasAlpha: boolean;
  /** Bits per channel of the stored samples. */
  bitDepth: number;
  /** True for palette (indexed) PNGs. */
  palette: boolean;
  /** WebP only: true when the bitstream is lossless (VP8L). */
  webpLossless: boolean;
}

/** True when a PNG carries an `acTL` chunk before its first `IDAT` (APNG). */
export function isApng(buf: Uint8Array): boolean {
  const view = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (view.length < 16 || view.readUInt32BE(0) !== 0x89504e47) return false;
  let offset = 8;
  while (offset + 8 <= view.length) {
    const length = view.readUInt32BE(offset);
    const type = view.toString('latin1', offset + 4, offset + 8);
    if (type === 'acTL') return true;
    if (type === 'IDAT' || type === 'IEND') return false;
    offset += 12 + length;
  }
  return false;
}

/** True when a WebP file stores a lossless (VP8L) bitstream. */
export function isLosslessWebp(buf: Uint8Array): boolean {
  const view = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (view.length < 16 || view.toString('latin1', 0, 4) !== 'RIFF') return false;
  if (view.toString('latin1', 8, 12) !== 'WEBP') return false;
  let offset = 12;
  while (offset + 8 <= view.length) {
    const type = view.toString('latin1', offset, offset + 4);
    const length = view.readUInt32LE(offset + 4);
    if (type === 'VP8L') return true;
    if (type === 'VP8 ') return false;
    offset += 8 + length + (length & 1);
  }
  return false;
}

/** True when the file stores its pixels lossily: JPEG, or WebP that is not lossless. */
export function isLossy(info: RasterInfo): boolean {
  return info.format === 'jpeg' || (info.format === 'webp' && !info.webpLossless);
}

const DEPTH_BITS: Record<string, number> = { uchar: 8, char: 8, ushort: 16, short: 16 };

/** Read metadata. Throws if the bytes are not an image sharp can open. */
export async function probeRaster(input: Buffer): Promise<RasterInfo> {
  // Deliberately not opened with `animated: true`: that makes libvips treat all
  // frames as one tall image, which fails its pixel limit for long recordings.
  // The frame count is reported either way.
  const meta = await sharp(input).metadata();
  const format = meta.format ?? 'unknown';
  let width = meta.width ?? 0;
  let height = meta.height ?? 0;
  if ((meta.orientation ?? 1) >= 5) [width, height] = [height, width];
  const animated = (meta.pages ?? 1) > 1 || (format === 'png' && isApng(input));
  return {
    format,
    width,
    height,
    animated,
    hasAlpha: meta.hasAlpha === true,
    bitDepth: DEPTH_BITS[meta.depth ?? 'uchar'] ?? 8,
    palette: meta.isPalette === true,
    webpLossless: format === 'webp' && isLosslessWebp(input),
  };
}
