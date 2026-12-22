/** Public programmatic API. */

export { createDarkTransform, DEFAULT_BG, DEFAULT_FG } from './color/transform.js';
export type { DarkOptions, DarkTransform, Rgb8 } from './color/transform.js';
export { createBaseMapping } from './color/base.js';
export type { BaseMapping } from './color/base.js';
export { createCanvasTone } from './color/canvas.js';
export type { CanvasTone } from './color/canvas.js';
export { parseCssColor, parseOpaqueColor } from './color/css.js';
export { classifyImage } from './classify/index.js';
export { rasterizeSvg } from './svg/render.js';
export type { ClassifiedImage, ClassifyOptions } from './classify/index.js';
export { decide, CONFIDENCE_THRESHOLD, THRESHOLDS } from './classify/decide.js';
export { measure } from './classify/metrics.js';
export { convertImage, MIME_TYPES } from './convert.js';
export {
  transformRaster,
  transformPixels,
  transformPixelsSelective,
  UnsupportedImageError,
} from './raster/transform.js';
export type { ConversionOptions, RasterOptions } from './raster/transform.js';
export { analyzeRegions, REGION } from './raster/regions.js';
export type { RegionPlan, RegionStats } from './raster/regions.js';
export { decodeRgba } from './raster/pixels.js';
export { probeRaster } from './raster/probe.js';
export { transformSvg, rewriteSvg, looksLikeSvg } from './svg/transform.js';
export { convertSvg, SVG_SELECTIVE, SHARED_COLOR_CONFLICT } from './svg/selective.js';
export type { SvgConversion } from './svg/selective.js';
export { measureContrastLoss, plannedPixels, GUARD } from './raster/guard.js';
export { measureColorOrder, ORDER } from './raster/order.js';
export type { ColorOrder } from './raster/order.js';
export { SvgParseError } from './svg/tokenize.js';
export { findImageReferences } from './discover/markdown.js';
export type { ImageReference, CompactPicture } from './discover/markdown.js';
export { tokenizeHtml, readTag } from './discover/html.js';
export type { HtmlToken, HtmlTag, HtmlAttribute } from './discover/html.js';
export { resolveSource, findDarkSibling, findRepositoryRoot } from './discover/resolve.js';
export {
  DoxygenConfigs,
  findDoxygenConfigs,
  readDoxygenConfig,
  doxygenReadsFile,
  isDoxygenConfigName,
} from './discover/doxygen.js';
export type { DoxygenConfig, DoxygenReader, DoxygenSearch } from './discover/doxygen.js';
export { run, collectMarkdownFiles } from './run.js';
export type { Report, ImageReport, ReferenceReport, RunOptions } from './run.js';
export { formatText, formatJson, formatChanges } from './report.js';
export { execute, settingsOf } from './write/index.js';
export type { ExecuteOptions, Execution, Mode } from './write/index.js';
export { buildPlan, pendingChanges } from './write/plan.js';
export type {
  Plan,
  VariantPlan,
  VariantStatus,
  FilePlan,
  PlannedEdit,
  HeldReference,
  DoxygenPlan,
} from './write/plan.js';
export { applyPlan } from './write/apply.js';
export type { ApplyResult } from './write/apply.js';
export {
  readManifest,
  parseManifest,
  serializeManifest,
  contentHash,
  ManifestError,
  MANIFEST_FILE,
  ENGINE_VERSIONS,
} from './write/manifest.js';
export type { Manifest, VariantRecord, VariantSettings } from './write/manifest.js';
export { rewriteMarkdown, buildPicture, buildImg } from './write/rewrite.js';
export type { Edit } from './write/rewrite.js';
export { renderPreview } from './preview.js';
export type {
  Classification,
  ContrastMetrics,
  Decision,
  ImageMetrics,
  ReasonCode,
  RegionMetrics,
  SvgEngineMetrics,
} from './types.js';
