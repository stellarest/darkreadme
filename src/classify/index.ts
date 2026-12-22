/**
 * Classification of one image file: reads the bytes, rules out everything
 * unsupported, measures the pixels and applies the decision rules.
 */

import { createBaseMapping } from '../color/base.js';
import { createDarkTransform, DEFAULT_BG, type Rgb8 } from '../color/transform.js';
import { measureContrastLoss, plannedPixels } from '../raster/guard.js';
import { readOnDarkPage } from '../raster/page.js';
import { decodeRgba, type RgbaImage } from '../raster/pixels.js';
import { isLossy, probeRaster } from '../raster/probe.js';
import { distanceTo } from '../raster/morph.js';
import { analyzeRegions, type RegionPlan } from '../raster/regions.js';
import type { ColorOrder } from '../raster/order.js';
import {
  convertPixels,
  encodeRaster,
  LIGHT_PAGE,
  RASTER_OUTPUT_FORMATS,
  type ConversionOptions,
} from '../raster/transform.js';
import { CANVAS, showsPage, type CanvasInkMask } from '../raster/canvas.js';
import { convertSvgUnguarded, finishSvg } from '../svg/selective.js';
import { SvgParseError } from '../svg/tokenize.js';
import { looksLikeSvg } from '../svg/transform.js';
import type { Classification, ImageMetrics } from '../types.js';
import { decide, THRESHOLDS } from './decide.js';
import { measure } from './metrics.js';

export const MIN_SIDE = 16;
export const MAX_PIXELS = 40_000_000;

export type ImageKind = 'svg' | 'raster';

export interface ClassifiedImage extends Classification {
  /** What the file is, by content. Undefined when it could not be read at all. */
  kind?: ImageKind;
  /** Raster container format, or `svg`. */
  format?: string;
  /**
   * The dark variant, when it was asked for (ClassifyOptions.variant) and the
   * decision is `convert`: the bytes `convertImage` gives with the default
   * colors. The contrast guard needs the variant anyway, so `--write` takes it
   * from here instead of converting the image a second time.
   */
  variant?: { data: Buffer; format: string };
}

export interface ClassifyOptions extends ConversionOptions {
  /** Return the encoded dark variant of an image that converts. */
  variant?: boolean;
}

/** What the guards need to know about the dark variant of an image. */
interface Variant {
  image: RgbaImage;
  /** The pixels the contrast guard has no business with. */
  ignore?: Uint8Array;
  /** Ink on the transparent canvas, in the tone that reads on both pages. */
  canvasInk?: CanvasInkMask;
  /** There are figures on the canvas, which stay as they are. */
  figures: boolean;
  /** What the order guard found. */
  order: ColorOrder;
  /** The uniform color function made it, because the selective transform would scramble a scale. */
  uniform: boolean;
}

/**
 * Decide, and when the answer is to convert, look at the variant first: the
 * order guard and the contrast guard may still say no.
 */
async function decideGuarded(
  metrics: ImageMetrics,
  image: RgbaImage,
  options: ClassifyOptions,
  variant: () => Promise<Variant | null>,
): Promise<Classification> {
  const first = decide(metrics);
  if (first.decision !== 'convert') return first;
  const after = await variant();
  if (!after) return first;
  metrics.order = {
    ramps: after.order.ramps,
    steps: after.order.steps,
    scrambled: after.order.scrambled,
    ...(after.uniform ? { fallback: 'uniform' as const } : {}),
  };
  const lossOn = (page: Rgb8) => {
    const loss = measureContrastLoss(
      image,
      after.image,
      LIGHT_PAGE,
      page,
      after.ignore,
      after.canvasInk,
    );
    return {
      strongEdges: loss.strongEdges,
      lostShare: Math.round(loss.lostShare * 10000) / 10000,
    };
  };
  if (after.figures) metrics.changedShare = changedShare(image, after.image);
  metrics.contrast = lossOn(DEFAULT_BG);
  // The variant may be shown on a light page all the same (SPEC 4.3). Unless
  // the page shows through somewhere, it looks the same there.
  if (!options.brightInk && showsPage(image)) metrics.lightPage = lossOn(LIGHT_PAGE);
  return decide(metrics);
}

/** Share of the visible pixels whose color differs between an image and its variant. */
function changedShare(before: RgbaImage, after: RgbaImage): number {
  let visible = 0;
  let changed = 0;
  for (let p = 0; p < before.data.length; p += 4) {
    if ((before.data[p + 3] as number) < CANVAS.alpha) continue;
    visible++;
    if (
      before.data[p] !== after.data[p] ||
      before.data[p + 1] !== after.data[p + 1] ||
      before.data[p + 2] !== after.data[p + 2]
    )
      changed++;
  }
  return visible > 0 ? changed / visible : 0;
}

/**
 * Content on a transparent canvas: add how the image reads on the dark page
 * as it is. What the conversion would keep has no say in that.
 */
function readFloating(metrics: ImageMetrics, image: RgbaImage, plan?: RegionPlan): ImageMetrics {
  if (metrics.borderTransparentShare < THRESHOLDS.floating) return metrics;
  const reading = readOnDarkPage(
    image,
    LIGHT_PAGE,
    DEFAULT_BG,
    plan ? plannedPixels(plan) : undefined,
  );
  metrics.darkPage = {
    strongEdges: reading.strongEdges,
    lostShare: Math.round(reading.lostShare * 10000) / 10000,
    panels: reading.panels,
    panelShare: Math.round(reading.panelShare * 10000) / 10000,
  };
  return metrics;
}

const unsupported = (detail: string, extra: Partial<ClassifiedImage> = {}): ClassifiedImage => ({
  decision: 'skip',
  reason: 'unsupported',
  confidence: 1,
  detail,
  ...extra,
});

async function classifySvg(input: Buffer, options: ClassifyOptions): Promise<ClassifiedImage> {
  const base = { kind: 'svg' as const, format: 'svg' };
  const text = input.toString('utf8');
  const transform = createDarkTransform();
  let conversion;
  try {
    conversion = await convertSvgUnguarded(text, transform, options);
  } catch (error) {
    if (error instanceof SvgParseError) return unsupported('unreadable: malformed SVG', base);
    throw error;
  }
  // `light-dark()` and the `color-scheme` property are the other ways an SVG
  // follows the theme on its own.
  if (
    conversion.themed ||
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
  if (conversion.unsafe.length > 0) {
    return unsupported(`svg: ${conversion.unsafe.join(', ')}`, base);
  }
  const { raster, plan } = conversion;
  if (!raster) return unsupported('unreadable: SVG could not be rendered', base);
  if (Math.min(raster.width, raster.height) < MIN_SIDE) return unsupported('tiny', base);
  // The selective engine keeps regions like the raster engine does, so the
  // raster rules apply. The uniform function changes every color: it is
  // judged by the colors alone, as it always was.
  const metrics = readFloating(measure(raster.image, plan), raster.image, plan);
  metrics.svg = conversion.engine;
  // The variant, as the guards leave it: the order guard may hand the image
  // to the uniform function.
  let final = conversion;
  const result = await decideGuarded(metrics, raster.image, options, async () => {
    final = await finishSvg(text, transform, conversion, options);
    const { variant, order } = final;
    if (!variant || !order) return null;
    metrics.svg = final.engine;
    const uniform = final.engine.engine === 'uniform';
    return {
      image: variant,
      order,
      uniform: uniform && conversion.engine.engine === 'selective',
      ...(plan && !uniform ? { ignore: keptNeighborhood(plan) } : {}),
      ...(uniform && final.figures ? { ignore: final.figures } : {}),
      figures: final.figures !== undefined || (plan?.stats.keptFigure ?? 0) > 0,
      ...(final.canvasInk ? { canvasInk: final.canvasInk } : {}),
    };
  });
  return {
    ...result,
    ...base,
    ...(options.variant && result.decision === 'convert'
      ? { variant: { data: Buffer.from(final.svg, 'utf8'), format: 'svg' } }
      : {}),
  };
}

/** The kept regions of a plan and the pixels right next to them. */
function keptNeighborhood(plan: RegionPlan): Uint8Array {
  const kept = new Uint8Array(plan.width * plan.height);
  for (let i = 0; i < kept.length; i++) if (plan.kind[i]) kept[i] = 1;
  const distance = distanceTo(kept, plan.width, plan.height, 3);
  for (let i = 0; i < kept.length; i++) if ((distance[i] as number) <= 2) kept[i] = 1;
  return kept;
}

/** Classify the bytes of an image file. Never throws for bad input. */
export async function classifyImage(
  input: Buffer,
  options: ClassifyOptions = {},
): Promise<ClassifiedImage> {
  if (looksLikeSvg(input.subarray(0, 4096).toString('utf8'))) return classifySvg(input, options);
  let info;
  try {
    info = await probeRaster(input);
  } catch {
    return unsupported('unreadable');
  }
  if (info.format === 'svg') return classifySvg(input, options);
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
  const plan = analyzeRegions(image, mapping, {
    lossy: isLossy(info),
    figures: options.figures ?? true,
  });
  let after: RgbaImage | null = null;
  const metrics = readFloating(measure(image, plan), image, plan);
  const result = await decideGuarded(metrics, image, options, async () => {
    const converted = convertPixels(image, createDarkTransform(), mapping, plan, options);
    after = converted.image;
    const uniform = converted.engine === 'uniform';
    return {
      image: converted.image,
      order: converted.order,
      uniform,
      // The uniform function changes every pixel: nothing is exempt.
      ...(uniform ? {} : { ignore: plannedPixels(plan) }),
      figures: plan.stats.keptFigure > 0,
      ...(converted.canvasInk ? { canvasInk: converted.canvasInk } : {}),
    };
  });
  if (!options.variant || result.decision !== 'convert' || !after) return { ...result, ...base };
  return {
    ...result,
    ...base,
    variant: { data: await encodeRaster(after, info, input.length), format: info.format },
  };
}
