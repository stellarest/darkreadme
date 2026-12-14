/**
 * Classification of one image file: reads the bytes, rules out everything
 * unsupported, measures the pixels and applies the decision rules.
 */

import sharp from 'sharp';
import { createBaseMapping } from '../color/base.js';
import { createDarkTransform } from '../color/transform.js';
import { decodeRgba } from '../raster/pixels.js';
import { isLossy, probeRaster } from '../raster/probe.js';
import { analyzeRegions } from '../raster/regions.js';
import { RASTER_OUTPUT_FORMATS } from '../raster/transform.js';
import { SvgParseError } from '../svg/tokenize.js';
import { looksLikeSvg, transformSvg } from '../svg/transform.js';
import type { Classification } from '../types.js';
import { decide } from './decide.js';
import { measure } from './metrics.js';

export const MIN_SIDE = 16;
export const MAX_PIXELS = 40_000_000;

export type ImageKind = 'svg' | 'raster';

export interface ClassifiedImage extends Classification {
  /** What the file is, by content. Undefined when it could not be read at all. */
  kind?: ImageKind;
  /** Raster container format, or `svg`. */
  format?: string;
}

const unsupported = (detail: string, extra: Partial<ClassifiedImage> = {}): ClassifiedImage => ({
  decision: 'skip',
  reason: 'unsupported',
  confidence: 1,
  detail,
  ...extra,
});

/** Rasterize an SVG for analysis at a size where its structure is measurable. */
export async function rasterizeSvg(source: Buffer, minSide = 256, maxSide = 1024) {
  const meta = await sharp(source).metadata();
  const longest = Math.max(meta.width ?? 0, meta.height ?? 0);
  if (!longest) throw new Error('SVG has no size');
  const target = Math.min(maxSide, Math.max(minSide, longest));
  const density = Math.min(2400, Math.max(1, (72 * target) / longest));
  return {
    image: await decodeRgba(source, { density }),
    width: meta.width ?? 0,
    height: meta.height ?? 0,
  };
}

async function classifySvg(input: Buffer): Promise<ClassifiedImage> {
  const base = { kind: 'svg' as const, format: 'svg' };
  let analysis;
  try {
    analysis = transformSvg(input.toString('utf8'), createDarkTransform());
  } catch (error) {
    if (error instanceof SvgParseError) return unsupported('unreadable: malformed SVG', base);
    throw error;
  }
  // `light-dark()` and the `color-scheme` property are the other ways an SVG
  // follows the theme on its own.
  const text = input.toString('utf8');
  if (
    analysis.themed ||
    /light-dark\(/i.test(text) ||
    /(?<!prefers-)color-scheme\s*:/i.test(text)
  ) {
    return {
      decision: 'skip',
      reason: 'already-themed',
      confidence: 1,
      detail: 'SVG adapts to the color scheme itself',
      ...base,
    };
  }
  if (analysis.unsafe.length > 0) return unsupported(`svg: ${analysis.unsafe.join(', ')}`, base);
  let raster;
  try {
    raster = await rasterizeSvg(input);
  } catch {
    return unsupported('unreadable: SVG could not be rendered', base);
  }
  if (Math.min(raster.width, raster.height) < MIN_SIDE) return unsupported('tiny', base);
  return { ...decide(measure(raster.image)), ...base };
}

/** Classify the bytes of an image file. Never throws for bad input. */
export async function classifyImage(input: Buffer): Promise<ClassifiedImage> {
  if (looksLikeSvg(input.subarray(0, 4096).toString('utf8'))) return classifySvg(input);
  let info;
  try {
    info = await probeRaster(input);
  } catch {
    return unsupported('unreadable');
  }
  if (info.format === 'svg') return classifySvg(input);
  const base = { kind: 'raster' as const, format: info.format };
  if (info.animated) return unsupported('animated', base);
  if (!(RASTER_OUTPUT_FORMATS as readonly string[]).includes(info.format)) {
    return unsupported(`format: ${info.format}`, base);
  }
  if (Math.min(info.width, info.height) < MIN_SIDE) return unsupported('tiny', base);
  if (info.width * info.height > MAX_PIXELS) return unsupported('huge', base);
  let image;
  try {
    image = await decodeRgba(input);
  } catch {
    return unsupported('unreadable', base);
  }
  // Rasters go through the selective engine: its region analysis says what
  // would be kept and whether every picture separates cleanly.
  const plan = analyzeRegions(image, createBaseMapping(), { lossy: isLossy(info) });
  return { ...decide(measure(image, plan)), ...base };
}
