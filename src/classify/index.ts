/**
 * Classification of one image file: reads the bytes, rules out everything
 * unsupported, measures the pixels and applies the decision rules.
 */

import sharp from 'sharp';
import { createBaseMapping } from '../color/base.js';
import { createDarkTransform, DEFAULT_BG } from '../color/transform.js';
import { measureContrastLoss, plannedPixels } from '../raster/guard.js';
import { decodeRgba, type RgbaImage } from '../raster/pixels.js';
import { isLossy, probeRaster } from '../raster/probe.js';
import { analyzeRegions } from '../raster/regions.js';
import { RASTER_OUTPUT_FORMATS, transformPixelsSelective } from '../raster/transform.js';
import { SvgParseError } from '../svg/tokenize.js';
import { looksLikeSvg, transformSvg } from '../svg/transform.js';
import type { Classification, ImageMetrics } from '../types.js';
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

/** The light page an image was made for. */
const LIGHT_PAGE = [255, 255, 255] as const;

/**
 * Decide, and when the answer is to convert, look at the variant first: the
 * contrast guard may still say no. `variant` produces the pixels of the dark
 * variant and the pixels the guard has no business with.
 */
async function decideGuarded(
  metrics: ImageMetrics,
  image: RgbaImage,
  variant: () => Promise<{ image: RgbaImage; ignore?: Uint8Array } | null>,
): Promise<Classification> {
  const first = decide(metrics);
  if (first.decision !== 'convert') return first;
  const after = await variant();
  if (!after) return first;
  const loss = measureContrastLoss(image, after.image, LIGHT_PAGE, DEFAULT_BG, after.ignore);
  metrics.contrast = {
    strongEdges: loss.strongEdges,
    lostShare: Math.round(loss.lostShare * 10000) / 10000,
  };
  return decide(metrics);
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
    density,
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
  const result = await decideGuarded(measure(raster.image), raster.image, async () => {
    try {
      const image = await decodeRgba(Buffer.from(analysis.svg, 'utf8'), {
        density: raster.density,
      });
      const same = image.width === raster.image.width && image.height === raster.image.height;
      return same ? { image } : null;
    } catch {
      return null;
    }
  });
  return { ...result, ...base };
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
  const mapping = createBaseMapping();
  const plan = analyzeRegions(image, mapping, { lossy: isLossy(info) });
  const result = await decideGuarded(measure(image, plan), image, async () => {
    const after = { ...image, data: Buffer.from(image.data) };
    transformPixelsSelective(after, mapping, plan);
    return { image: after, ignore: plannedPixels(plan) };
  });
  return { ...result, ...base };
}
