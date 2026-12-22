/**
 * Raster transform: decode, run every pixel through the color function,
 * re-encode in the input's format and dimensions.
 */

import sharp from 'sharp';
import { createBaseMapping, type BaseMapping } from '../color/base.js';
import type { DarkTransform, Rgb8 } from '../color/transform.js';
import {
  applyCanvasInk,
  createInkTones,
  hasCanvas,
  locateCanvasInk,
  type CanvasInkMask,
  type InkOptions,
} from './canvas.js';
import { measureColorOrder, unorderedPixels, type ColorOrder } from './order.js';
import { decodeRgba, type RgbaImage } from './pixels.js';
import { isLossy, probeRaster, type RasterInfo } from './probe.js';
import { analyzeRegions, type RegionPlan } from './regions.js';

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

/**
 * The selective (v2) transform, in place: frozen pixels are not touched,
 * everything else goes through the base mapping, and the pixels the plan
 * names explicitly (fringes, shadows) get the plan's color. Alpha is never
 * written. Returns the plan that was applied.
 */
export function transformPixelsSelective(
  image: RgbaImage,
  base: BaseMapping,
  plan: RegionPlan = analyzeRegions(image, base),
): RegionPlan {
  const { data } = image;
  const { keep } = plan;
  // Direct-mapped cache: flat graphics repeat a handful of colors.
  const keys = new Int32Array(8192).fill(-1);
  const values = new Int32Array(8192);
  for (let i = 0, p = 0; p < data.length; i++, p += 4) {
    if (keep[i]) continue;
    const r = data[p] as number;
    const g = data[p + 1] as number;
    const b = data[p + 2] as number;
    const key = (r << 16) | (g << 8) | b;
    const slot = (key ^ (key >> 11) ^ (key >> 5)) & 8191;
    let out: number;
    if (keys[slot] === key) out = values[slot] as number;
    else {
      out = base.packed(r, g, b);
      keys[slot] = key;
      values[slot] = out;
    }
    data[p] = out >> 16;
    data[p + 1] = (out >> 8) & 255;
    data[p + 2] = out & 255;
  }
  for (let k = 0; k < plan.overrides; k++) {
    const p = (plan.overrideIndex[k] as number) * 4;
    const out = plan.overrideColor[k] as number;
    data[p] = out >> 16;
    data[p + 1] = (out >> 8) & 255;
    data[p + 2] = out & 255;
  }
  return plan;
}

/** The light page an image was made for. */
export const LIGHT_PAGE: Rgb8 = [255, 255, 255];

export interface PixelConversion {
  /** The dark variant; the input is not touched. */
  image: RgbaImage;
  /**
   * `selective`: the plan was applied. `uniform`: the selective result would
   * have scrambled a color scale, and every pixel went through the uniform
   * color function instead, which inverts lightness and keeps nothing.
   */
  engine: 'selective' | 'uniform';
  /** The color ramps of the input and whether `image` shows them in order. */
  order: ColorOrder;
  /**
   * The ink that stands on the transparent canvas and took a tone of its own
   * (`canvas.ts`); absent when there is none.
   */
  canvasInk?: CanvasInkMask;
}

/** What an author may ask of a conversion, raster or SVG. */
export interface ConversionOptions extends InkOptions {
  /**
   * Development aid: `false` maps figures on a transparent canvas like
   * everything else instead of keeping them. Default true.
   */
  figures?: boolean;
}

/**
 * The dark variant of decoded pixels. Ink on a transparent canvas gets its
 * tone (`canvas.ts`), whichever engine made it, and the order guard (SPEC 4.3)
 * judges the result: the selective transform first; when it would fold a color
 * scale (part kept, part mapped) and the image holds no picture, the uniform
 * color function, provided that one keeps the order. Otherwise the selective
 * result is returned with `order.scrambled` set, and the classifier skips the
 * image.
 *
 * Ink that keeps its tone because it reads (`color/readable.ts`) may be what
 * folds the scale: its middle would stay while its ends trade places. The
 * scale comes first, so either engine gets a second try without that rule.
 */
export function convertPixels(
  before: RgbaImage,
  transform: DarkTransform,
  base: BaseMapping,
  plan: RegionPlan,
  options: ConversionOptions = {},
): PixelConversion {
  const canvas = hasCanvas(before);
  const make = (engine: PixelConversion['engine'], readableInk: boolean) => {
    const selective = engine === 'selective';
    const image = { ...before, data: Buffer.from(before.data) };
    if (selective) transformPixelsSelective(image, base, plan);
    else transformPixels(image, transform);
    let canvasInk: CanvasInkMask | undefined;
    let readable = false;
    if (canvas) {
      const normal = (c: Rgb8) =>
        selective ? base.rgb8(c[0], c[1], c[2]) : transform.rgb8(c[0], c[1], c[2]);
      const tones = createInkTones(base.bg, base.fg, normal, selective, {
        ...options,
        readableInk,
      });
      const ink = locateCanvasInk(before, image, tones, selective ? plan.keep : undefined);
      if (ink.pixels > 0) canvasInk = applyCanvasInk(image, ink);
      readable = ink.reads.includes(1);
    }
    const order = measureOrder(before, image, base.bg, selective ? plan : undefined);
    const made: PixelConversion = { image, engine, order, ...(canvasInk ? { canvasInk } : {}) };
    return { made, readable };
  };
  /** The result of an engine: with the rule for readable ink, or without when only that keeps the order. */
  const convert = (engine: PixelConversion['engine']) => {
    const { made, readable } = make(engine, options.readableInk !== false);
    if (!made.order.scrambled || !readable) return made;
    const strict = make(engine, false).made;
    return strict.order.scrambled ? made : strict;
  };
  const selective = convert('selective');
  if (!selective.order.scrambled || plan.stats.pictures > 0) return selective;
  const uniform = convert('uniform');
  return uniform.order.scrambled ? selective : uniform;
}

/**
 * The order of the color scales in a variant. What the plan keeps for itself
 * (pictures, figures) takes no part, with one exception: a scale of the mapped
 * part that goes on in a figure, like a legend next to a heatmap, has to show
 * the same tones in both.
 */
export function measureOrder(
  before: RgbaImage,
  after: RgbaImage,
  bg: Rgb8,
  plan?: RegionPlan,
): ColorOrder {
  if (!plan) return measureColorOrder(before, after, LIGHT_PAGE, bg);
  const order = measureColorOrder(before, after, LIGHT_PAGE, bg, unorderedPixels(plan));
  if (plan.stats.keptFigure === 0 || order.ramps === 0 || order.scrambled) return order;
  const all = measureColorOrder(before, after, LIGHT_PAGE, bg, unorderedPixels(plan, false));
  return all.scrambled ? all : order;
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
/** Above this many pixels the PNG encoder trades a little size for speed. */
const LARGE_IMAGE_PIXELS = 2_000_000;

async function encodePng(image: RgbaImage, keepAlpha: boolean): Promise<Buffer> {
  // Adaptive filtering at the highest compression level takes seconds on a
  // large image and gains a few percent over level 6, so large images get
  // level 6 there. The candidates are encoded side by side.
  const large = image.width * image.height > LARGE_IMAGE_PIXELS;
  const candidates: Buffer[] = await Promise.all([
    rawInput(image, keepAlpha).png({ compressionLevel: 9, adaptiveFiltering: false }).toBuffer(),
    rawInput(image, keepAlpha)
      .png({ compressionLevel: large ? 6 : 9, adaptiveFiltering: true })
      .toBuffer(),
  ]);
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

/**
 * Encode transformed pixels in the format of the source image. `sourceBytes`
 * is the size of the source file (a JPEG variant is kept near it).
 */
export async function encodeRaster(
  image: RgbaImage,
  info: RasterInfo,
  sourceBytes: number,
): Promise<Buffer> {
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

export interface RasterOptions extends ConversionOptions {
  /**
   * `selective` (default): the v2 engine, base mapping plus kept regions; it
   * falls back to the uniform function by itself when it would scramble a
   * color scale (see `convertPixels`).
   * `uniform`: the v1 engine, every pixel through the v1 color function and
   * nothing else.
   */
  engine?: 'selective' | 'uniform';
  /** Selective engine: find and suppress shadows (default true). */
  shadows?: boolean;
}

/**
 * Produce the dark variant of a PNG, JPEG or static WebP file.
 * Throws UnsupportedImageError for animated or other-format inputs.
 */
export async function transformRaster(
  input: Buffer,
  transform: DarkTransform,
  options: RasterOptions = {},
): Promise<RasterResult> {
  const info = await probeRaster(input);
  if (!(RASTER_OUTPUT_FORMATS as readonly string[]).includes(info.format)) {
    throw new UnsupportedImageError(`unsupported raster format: ${info.format}`);
  }
  if (info.animated) throw new UnsupportedImageError('animated images are not supported');
  let image = await decodeRgba(input);
  if (options.engine === 'uniform') transformPixels(image, transform);
  else {
    const base = createBaseMapping({ bg: transform.options.bg, fg: transform.options.fg });
    const plan = analyzeRegions(image, base, {
      shadows: options.shadows ?? true,
      lossy: isLossy(info),
      figures: options.figures ?? true,
    });
    image = convertPixels(image, transform, base, plan, options).image;
  }
  const data = await encodeRaster(image, info, input.length);
  return {
    data,
    format: info.format as RasterOutputFormat,
    width: image.width,
    height: image.height,
  };
}
