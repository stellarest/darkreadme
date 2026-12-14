/** Public programmatic API. */

export { createDarkTransform, DEFAULT_BG, DEFAULT_FG } from './color/transform.js';
export type { DarkOptions, DarkTransform, Rgb8 } from './color/transform.js';
export { createBaseMapping } from './color/base.js';
export type { BaseMapping } from './color/base.js';
export { parseCssColor, parseOpaqueColor } from './color/css.js';
export { classifyImage, rasterizeSvg } from './classify/index.js';
export type { ClassifiedImage } from './classify/index.js';
export { decide, CONFIDENCE_THRESHOLD, THRESHOLDS } from './classify/decide.js';
export { measure } from './classify/metrics.js';
export { convertImage, MIME_TYPES } from './convert.js';
export {
  transformRaster,
  transformPixels,
  transformPixelsSelective,
  UnsupportedImageError,
} from './raster/transform.js';
export type { RasterOptions } from './raster/transform.js';
export { analyzeRegions, REGION } from './raster/regions.js';
export type { RegionPlan, RegionStats } from './raster/regions.js';
export { decodeRgba } from './raster/pixels.js';
export { probeRaster } from './raster/probe.js';
export { transformSvg, looksLikeSvg } from './svg/transform.js';
export { SvgParseError } from './svg/tokenize.js';
export { findImageReferences } from './discover/markdown.js';
export type { ImageReference } from './discover/markdown.js';
export { resolveSource, findDarkSibling, findRepositoryRoot } from './discover/resolve.js';
export { run, collectMarkdownFiles } from './run.js';
export type { Report, ImageReport, ReferenceReport, RunOptions } from './run.js';
export { formatText, formatJson } from './report.js';
export { renderPreview } from './preview.js';
export type { Classification, Decision, ImageMetrics, ReasonCode, RegionMetrics } from './types.js';
