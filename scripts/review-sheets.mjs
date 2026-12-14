// Builds the review evidence for a round: contact sheets, results.json and
// summary.md under notes/review/<round>/ (git-ignored).
//
// Usage: npm run review [-- <round> [<previous round>]]   (default: round-4 round-3a)
//
// Each sheet row is one image. Columns, left to right:
//   1. original on a white page (#ffffff)
//   2. original on the dark page (#0d1117): what GitHub dark-mode users see today
//   3. the dark variant on the dark page, or "SKIP" when the classifier skips
//   4. skipped images: the conversion forced anyway ("FORCED"), to judge the
//      skip; converted images: what the engine of the previous round made of
//      the image, or "same as <previous>" when the variant is byte-identical
//
// The engine of the previous round is a build of that round's source tree,
// expected at .tmp/engine-<previous>/dist (or $DARKREADME_PREVIOUS_ENGINE):
//
//   mkdir -p .tmp/engine-2a
//   git archive <last commit of the round> src tsconfig.json tsconfig.build.json | tar -x -C .tmp/engine-2a
//   npx tsc -p .tmp/engine-2a/tsconfig.build.json
//
// Without it column 4 says so and the summary cannot list changed variants.
//
// Zoom sheets (zoom-NN.png) show boundary-critical cases at 400%: the
// original, the previous engine's result and this engine's result. The window
// of a case is not picked by hand: it is the one where the two results
// differ most, or, when they do not differ, the one with the most kept-region
// outline, shadow and pale-texture pixels. The exception is a case whose
// round checklist names a part of the image (a logo inside a diagram, a
// chart legend): its window is written down in ZOOM_CASES and the sheet says
// "by checklist". SVGs are zoomed on a rendering.
//
// Nothing here is curated: fixtures and the README's demo images are all
// shown, corpus images are all shown while they fit (otherwise sampled evenly
// across verdicts in a fixed order), and results are never retouched.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import {
  analyzeRegions,
  classifyImage,
  convertImage,
  createBaseMapping,
  createDarkTransform,
  decodeRgba,
  rasterizeSvg,
  run,
} from '../dist/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROUND = process.argv[2] ?? 'round-4';
const PREVIOUS = process.argv[3] ?? 'round-3a';
const OUT = join(ROOT, 'notes', 'review', ROUND);
/** Short name of the previous round, as it appears on the sheets: "2A". */
const PREV = PREVIOUS.replace(/^round-/, '').toUpperCase();
const PREVIOUS_ENGINE =
  process.env.DARKREADME_PREVIOUS_ENGINE ??
  join(ROOT, '.tmp', `engine-${PREVIOUS.replace(/^round-/, '')}`, 'dist');
const previousEngine = existsSync(join(PREVIOUS_ENGINE, 'index.js'))
  ? await import(pathToFileURL(join(PREVIOUS_ENGINE, 'index.js')).href)
  : null;

const WHITE = '#ffffff';
const DARK = '#0d1117';
const SHEET_WIDTH = 1960;
const MARGIN = 16;
const GAP = 8;
const LABEL_HEIGHT = 46;
const CELL_HEIGHT = 230;
const HEADER_HEIGHT = 56;
const ROWS_PER_SHEET = 8;
const MAX_CORPUS_SHEETS = 24;
const MAX_SHEET_BYTES = 4 * 1024 * 1024;
const CELL_WIDTH = Math.floor((SHEET_WIDTH - 2 * MARGIN - 3 * GAP) / 4);

const transform = createDarkTransform();

// Zoom cases: images where the boundary of a kept region, or a shadow,
// decides whether the result is acceptable. The list follows the checklist of
// the round; the window inside each image is chosen by `zoomWindow`, unless
// the checklist names a part of the image: then `focus` is that part.
const ZOOM_SCALE = 4;
const ZOOM_WIDTH = 232;
const ZOOM_HEIGHT = 132;
const ZOOMS_PER_SHEET = 3;
const ZOOM_CASES = [
  // The checklist of round 4: the two demo logos, the legend of the demo
  // chart, the shared SVG color, the two icons that are lifted, not kept.
  'docs/images/logo.png',
  { label: 'docs/images/architecture.png', focus: { left: 8, top: 0 }, part: 'the Lumen logo' },
  { label: 'docs/images/chart.png', focus: { left: 66, top: 308 }, part: 'the legend' },
  'docs/images/chart.png',
  {
    label: 'corpus/traefik__traefik/docs/content/assets/img/traefik-architecture.png',
    focus: { left: 2792, top: 808 },
    part: 'the Docker whale (the window of round 3A)',
  },
  {
    label: 'corpus/dapr__dapr/img/overview.png',
    focus: { left: 744, top: 572 },
    part: 'the PostgreSQL elephant (the window of round 3A)',
  },
  // Holes of kept fills, and colors that are lifted only as far as needed.
  'fixtures/shapes-holes.png',
  'fixtures/lines-blue.png',
  // The targets of round 3A.
  'corpus/google-research__vision_transformer/mixer_figure.png',
  'corpus/NVlabs__stylegan3/docs/avg_spectra_screen0_half.png',
  'corpus/sharkdp__hyperfine/doc/execution-order.png',
  'corpus/facebookresearch__detectron2/.github/Detectron2-Logo-Horz.svg',
  'corpus/sindresorhus__awesome/media/logo.svg',
  // SVG logos and charts: where a kept mark meets recolored content.
  'corpus/gradio-app__gradio/readme_files/pnpm.svg',
  'corpus/microsoft__mimalloc/doc/unreal-logo.svg',
  'corpus/godotengine__godot/misc/logo/logo_outlined.svg',
  'corpus/ibireme__yyjson/doc/images/perf_reader_ec2.svg',
  'corpus/simdjson__simdjson/images/official_logo/logo_noir/SVG/logo_simdjson_noir.svg',
  'fixtures/svg-attributes.svg',
  // Rasters whose variant changed, or that are newly skipped.
  'corpus/AUTOMATIC1111__stable-diffusion-webui/screenshot.png',
  'corpus/CompVis__latent-diffusion/assets/modelfigure.png',
  'corpus/CompVis__stable-diffusion/assets/v1-variants-scores.jpg',
  'corpus/donnemartin__system-design-primer/images/cdCv5g7.png',
  'corpus/donnemartin__system-design-primer/images/wXGqG5f.png',
  'corpus/simdutf__simdutf/doc/utf8utf16.png',
  'corpus/traefik__traefik/docs/content/assets/img/traefik-architecture.png',
  'corpus/dapr__dapr/img/overview.png',
  // Kept pictures that must not have changed.
  'corpus/openai__CLIP/CLIP.png',
  'corpus/karpathy__minGPT/mingpt.jpg',
  'corpus/donnemartin__system-design-primer/images/JdAsdvG.jpg',
  // The new fixtures.
  'fixtures/figure-pale-patches.png',
  'fixtures/chart-sequential-scale.png',
];

const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const textSvg = (
  width,
  height,
  lines,
  { size = 18, fill = '#1f2328', background = 'none', weight = 400 } = {},
) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
      (background === 'none'
        ? ''
        : `<rect width="${width}" height="${height}" fill="${background}"/>`) +
      lines
        .map(
          (line, i) =>
            `<text x="${line.x ?? 0}" y="${line.y ?? size * (i + 1) + 2}" font-family="Helvetica, Arial, sans-serif" font-size="${line.size ?? size}" font-weight="${line.weight ?? weight}" fill="${line.fill ?? fill}"${line.anchor ? ` text-anchor="${line.anchor}"` : ''}>${escapeXml(line.text)}</text>`,
        )
        .join('') +
      `</svg>`,
  );

/** One cell: `image` (a buffer sharp can read, or null) centered on `background`, with an optional note. */
async function cell(image, background, note = null, noteColor = '#8b949e') {
  const layers = [];
  if (image) {
    try {
      const meta = await sharp(image).metadata();
      const scale = Math.min((CELL_WIDTH - 16) / meta.width, (CELL_HEIGHT - 16) / meta.height, 2);
      const width = Math.max(1, Math.round(meta.width * scale));
      const height = Math.max(1, Math.round(meta.height * scale));
      // SVGs are rasterized at the target size instead of being upscaled.
      const density = meta.format === 'svg' ? Math.min(2400, Math.max(1, 72 * scale)) : undefined;
      const resized = await sharp(image, density ? { density } : {})
        .rotate()
        .resize(width, height, { fit: 'fill' })
        .png()
        .toBuffer();
      layers.push({
        input: resized,
        left: Math.round((CELL_WIDTH - width) / 2),
        top: Math.round((CELL_HEIGHT - height) / 2),
      });
    } catch (error) {
      note = `cannot render: ${String(error.message ?? error).slice(0, 60)}`;
    }
  }
  if (note) {
    const big = !image;
    layers.push({
      input: textSvg(CELL_WIDTH, big ? 40 : 22, [
        {
          text: note,
          x: big ? CELL_WIDTH / 2 : CELL_WIDTH - 6,
          y: big ? 28 : 16,
          anchor: big ? 'middle' : 'end',
          size: big ? 24 : 13,
          weight: 700,
          fill: noteColor,
        },
      ]),
      left: 0,
      top: big ? Math.round(CELL_HEIGHT / 2 - 20) : 2,
    });
  }
  return sharp({ create: { width: CELL_WIDTH, height: CELL_HEIGHT, channels: 3, background } })
    .composite(layers)
    .png()
    .toBuffer();
}

const isSvg = (entry) => /\.svg$/i.test(entry.label);

async function tryConvert(convert, bytes, t) {
  try {
    return (await convert(bytes, t)).data;
  } catch (error) {
    return String(error.message ?? error);
  }
}

/** Share of the pixels that differ between two variants of the same image. */
async function changedShare(entry, a, b) {
  try {
    const density = isSvg(entry) ? (await rasterizeSvg(entry.bytes)).density : undefined;
    const [x, y] = await Promise.all([decodeRgba(a, { density }), decodeRgba(b, { density })]);
    if (x.width !== y.width || x.height !== y.height) return 1;
    let changed = 0;
    for (let p = 0; p < x.data.length; p += 4) {
      if (
        x.data[p] !== y.data[p] ||
        x.data[p + 1] !== y.data[p + 1] ||
        x.data[p + 2] !== y.data[p + 2] ||
        x.data[p + 3] !== y.data[p + 3]
      )
        changed++;
    }
    return changed / (x.width * x.height);
  } catch {
    return null;
  }
}

/**
 * Convert every image with this engine and with the previous round's (forced:
 * whatever the verdict), and note how the two variants compare.
 */
async function attachVariants(entries, previousVerdicts) {
  for (const entry of entries) {
    entry.variant = await tryConvert(convertImage, entry.bytes, transform);
    entry.previousVerdict = previousVerdicts?.get(entry.label) ?? null;
    // An image the previous round did not record (a new fixture, a demo
    // image) is classified with that round's engine.
    if (!entry.previousVerdict && previousEngine) {
      try {
        const { decision, reason, confidence } = await previousEngine.classifyImage(entry.bytes);
        entry.previousVerdict = { decision, reason, confidence, byEngine: true };
      } catch {
        entry.previousVerdict = null;
      }
    }
    entry.previousVariant = previousEngine
      ? await tryConvert(
          previousEngine.convertImage,
          entry.bytes,
          previousEngine.createDarkTransform(),
        )
      : null;
    if (typeof entry.variant === 'string' || typeof entry.previousVariant !== 'object') continue;
    if (entry.previousVariant === null) continue;
    if (entry.variant.equals(entry.previousVariant)) entry.variantChange = { same: true };
    else {
      entry.variantChange = {
        same: false,
        changedShare: await changedShare(entry, entry.previousVariant, entry.variant),
      };
    }
  }
}

async function rowCells(entry) {
  const bytes = entry.bytes;
  const cells = [await cell(bytes, WHITE), await cell(bytes, DARK)];
  const { variant, previousVariant, previousVerdict } = entry;
  if (entry.decision === 'convert') {
    cells.push(
      typeof variant === 'string'
        ? await cell(null, DARK, `FAILED: ${variant.slice(0, 40)}`, '#ff7b72')
        : await cell(variant, DARK),
    );
    if (previousVariant === null) cells.push(await cell(null, DARK, `no ${PREV} engine build`));
    else if (typeof previousVariant === 'string') cells.push(await cell(null, DARK, 'n/a'));
    else if (previousVerdict && previousVerdict.decision !== 'convert')
      cells.push(await cell(previousVariant, DARK, `${PREV}: SKIP (forced ${PREV})`, '#d29922'));
    else if (entry.variantChange?.same) cells.push(await cell(null, DARK, `same as ${PREV}`));
    else cells.push(await cell(previousVariant, DARK, previousVerdict ? PREV : `${PREV} engine`));
  } else {
    cells.push(await cell(null, DARK, 'SKIP'));
    cells.push(
      typeof variant === 'string'
        ? await cell(null, DARK, 'cannot force')
        : await cell(variant, DARK, 'FORCED', '#d29922'),
    );
  }
  return cells;
}

async function encodeSheet(raw, width, height) {
  let scale = 1;
  for (;;) {
    const base = () => {
      const s = sharp(raw, { raw: { width, height, channels: 3 } });
      return scale === 1 ? s : s.resize(Math.round(width * scale));
    };
    let out = await base().png({ compressionLevel: 9 }).toBuffer();
    if (out.length <= MAX_SHEET_BYTES) return out;
    out = await base()
      .png({ palette: true, quality: 90, effort: 8, compressionLevel: 9 })
      .toBuffer();
    if (out.length <= MAX_SHEET_BYTES) return out;
    scale *= 0.85;
  }
}

async function writeSheets(prefix, title, entries) {
  const sheets = [];
  for (let start = 0, index = 1; start < entries.length; start += ROWS_PER_SHEET, index++) {
    const rows = entries.slice(start, start + ROWS_PER_SHEET);
    const rowHeight = LABEL_HEIGHT + CELL_HEIGHT + GAP;
    const height = HEADER_HEIGHT + rows.length * rowHeight + MARGIN;
    const layers = [
      {
        input: textSvg(SHEET_WIDTH - 2 * MARGIN, HEADER_HEIGHT, [
          {
            text: `${title}  ${index}/${Math.ceil(entries.length / ROWS_PER_SHEET)}`,
            y: 22,
            size: 20,
            weight: 700,
          },
          {
            text: `columns: 1 original on white | 2 original on dark | 3 dark variant, or SKIP | 4 skipped: forced (FORCED); converted: ${PREV} result, or "same as ${PREV}"`,
            y: 46,
            size: 15,
            fill: '#59636e',
          },
        ]),
        left: MARGIN,
        top: 0,
      },
    ];
    for (let r = 0; r < rows.length; r++) {
      const entry = rows[r];
      const top = HEADER_HEIGHT + r * rowHeight;
      const verdict = `${entry.decision.toUpperCase()}  ${entry.reason}  ${entry.confidence.toFixed(2)}`;
      layers.push({
        input: textSvg(SHEET_WIDTH - 2 * MARGIN, LABEL_HEIGHT, [
          {
            text: entry.label.length > 110 ? `...${entry.label.slice(-107)}` : entry.label,
            y: 18,
            size: 16,
            weight: 700,
          },
          {
            text: `${verdict}${entry.detail ? `   (${entry.detail.slice(0, 120)})` : ''}`,
            y: 39,
            size: 16,
            fill: entry.decision === 'convert' ? '#1a7f37' : '#9a6700',
          },
        ]),
        left: MARGIN,
        top,
      });
      const cells = await rowCells(entry);
      cells.forEach((input, c) =>
        layers.push({ input, left: MARGIN + c * (CELL_WIDTH + GAP), top: top + LABEL_HEIGHT }),
      );
    }
    const raw = await sharp({
      create: { width: SHEET_WIDTH, height, channels: 3, background: '#f6f8fa' },
    })
      .composite(layers)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (raw.info.channels !== 3) throw new Error(`unexpected sheet channels: ${raw.info.channels}`);
    const name = `${prefix}-${String(index).padStart(2, '0')}.png`;
    const png = await encodeSheet(raw.data, raw.info.width, raw.info.height);
    await writeFile(join(OUT, name), png);
    sheets.push({ name, rows: rows.map((e) => e.label), bytes: png.length });
    console.log(`${name}  ${rows.length} rows  ${(png.length / 1024).toFixed(0)} kB`);
  }
  return sheets;
}

/**
 * The window of the image with the most to judge. Where the previous engine
 * and this one differ, that is where they differ; otherwise outline pixels of
 * kept regions count most, then pale texture and shadow pixels; an image with
 * none of these gets the window with the most ink edges.
 */
function zoomWindow(image, plan, pale, differs) {
  const { width, height, data } = image;
  const w = Math.min(ZOOM_WIDTH, width);
  const h = Math.min(ZOOM_HEIGHT, height);
  const overridden = new Uint8Array(width * height);
  for (let k = 0; k < plan.overrides; k++) overridden[plan.overrideIndex[k]] = 1;
  const sum = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      let score = 0;
      if (differs) score += differs[i] ? 1 : 0;
      else {
        if (x + 1 < width && plan.keep[i] !== plan.keep[i + 1]) score += 8;
        if (y + 1 < height && plan.keep[i] !== plan.keep[i + width]) score += 8;
        if (pale && pale[i]) score += 4;
        if (overridden[i]) score += 2;
      }
      if (x + 1 < width && Math.abs(data[i * 4 + 1] - data[i * 4 + 5]) > 48) score += 0.05;
      row += score;
      sum[(y + 1) * (width + 1) + x + 1] = sum[y * (width + 1) + x + 1] + row;
    }
  }
  let best = { x: 0, y: 0, score: -1 };
  for (let y = 0; y + h <= height; y += 4) {
    for (let x = 0; x + w <= width; x += 4) {
      const score =
        sum[(y + h) * (width + 1) + x + w] -
        sum[y * (width + 1) + x + w] -
        sum[(y + h) * (width + 1) + x] +
        sum[y * (width + 1) + x];
      if (score > best.score) best = { x, y, score };
    }
  }
  return { left: best.x, top: best.y, width: w, height: h };
}

async function writeZooms(entries) {
  const byLabel = new Map(entries.map((e) => [e.label, e]));
  const base = createBaseMapping();
  const panels = [];
  for (const zoomCase of ZOOM_CASES) {
    const {
      label,
      focus = null,
      part = null,
    } = typeof zoomCase === 'string' ? { label: zoomCase } : zoomCase;
    const entry = byLabel.get(label);
    if (!entry) {
      console.log(`zoom: ${label} is not available`);
      continue;
    }
    if (typeof entry.variant === 'string') {
      console.log(`zoom: ${label}: ${entry.variant}`);
      continue;
    }
    let image;
    let result;
    let previous = null;
    try {
      // An SVG is zoomed on the rendering its analysis is made on.
      const density = isSvg(entry) ? (await rasterizeSvg(entry.bytes)).density : undefined;
      image = await decodeRgba(entry.bytes, { density });
      result = await decodeRgba(entry.variant, { density });
      if (entry.previousVariant && typeof entry.previousVariant !== 'string')
        previous = await decodeRgba(entry.previousVariant, { density });
    } catch (error) {
      console.log(`zoom: ${label}: ${String(error.message ?? error)}`);
      continue;
    }
    const sameSize = (other) => other.width === image.width && other.height === image.height;
    if (!sameSize(result) || (previous && !sameSize(previous))) {
      console.log(`zoom: ${label}: variant size differs`);
      continue;
    }
    let differs = null;
    if (previous) {
      const mask = new Uint8Array(image.width * image.height);
      let count = 0;
      for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
        if (
          Math.abs(result.data[p] - previous.data[p]) > 12 ||
          Math.abs(result.data[p + 1] - previous.data[p + 1]) > 12 ||
          Math.abs(result.data[p + 2] - previous.data[p + 2]) > 12
        ) {
          mask[i] = 1;
          count++;
        }
      }
      if (count >= 64) differs = mask;
    }
    const inspect = {};
    const plan = analyzeRegions(image, base, { canvasIslands: isSvg(entry), inspect });
    const width = Math.min(ZOOM_WIDTH, image.width);
    const height = Math.min(ZOOM_HEIGHT, image.height);
    const window = focus
      ? {
          left: Math.max(0, Math.min(focus.left, image.width - width)),
          top: Math.max(0, Math.min(focus.top, image.height - height)),
          width,
          height,
        }
      : zoomWindow(image, plan, inspect.pale ?? null, differs);
    const crop = (pixels, background) =>
      sharp(pixels.data, { raw: { width: pixels.width, height: pixels.height, channels: 4 } })
        .extract(window)
        .resize(window.width * ZOOM_SCALE, window.height * ZOOM_SCALE, { kernel: 'nearest' })
        .flatten({ background })
        .png()
        .toBuffer();
    panels.push({
      label,
      entry,
      window,
      windowBy: focus ? `checklist: ${part}` : differs ? 'difference' : 'outline',
      original: await crop(image, WHITE),
      previous: previous ? await crop(previous, DARK) : null,
      result: await crop(result, DARK),
    });
  }
  const columns = previousEngine ? 3 : 2;
  const panelWidth = ZOOM_WIDTH * ZOOM_SCALE;
  const panelHeight = ZOOM_HEIGHT * ZOOM_SCALE;
  const sheetWidth = 2 * MARGIN + columns * panelWidth + (columns - 1) * GAP;
  const rowHeight = LABEL_HEIGHT + panelHeight + GAP;
  const sheets = [];
  for (let start = 0, index = 1; start < panels.length; start += ZOOMS_PER_SHEET, index++) {
    const rows = panels.slice(start, start + ZOOMS_PER_SHEET);
    const height = HEADER_HEIGHT + rows.length * rowHeight + MARGIN;
    const layers = [
      {
        input: textSvg(sheetWidth - 2 * MARGIN, HEADER_HEIGHT, [
          {
            text: `zoom at ${ZOOM_SCALE * 100}%  ${index}/${Math.ceil(panels.length / ZOOMS_PER_SHEET)}`,
            y: 22,
            size: 20,
            weight: 700,
          },
          {
            text:
              (previousEngine
                ? `left: original on white | middle: ${PREV} engine on dark | right: this engine on dark`
                : 'left: original on white | right: this engine on dark') +
              ' (forced when the verdict is SKIP). Window: where the two results differ most, else most kept-region outline, pale texture and shadow pixels; "by checklist": the named part.',
            y: 46,
            size: 15,
            fill: '#59636e',
          },
        ]),
        left: MARGIN,
        top: 0,
      },
    ];
    for (let r = 0; r < rows.length; r++) {
      const panel = rows[r];
      const top = HEADER_HEIGHT + r * rowHeight;
      const { entry, window } = panel;
      const change = entry.variantChange
        ? entry.variantChange.same
          ? `   variant: same as ${PREV}`
          : `   variant: differs from ${PREV}`
        : '';
      layers.push({
        input: textSvg(sheetWidth - 2 * MARGIN, LABEL_HEIGHT, [
          { text: panel.label, y: 18, size: 16, weight: 700 },
          {
            text: `${entry.decision.toUpperCase()}  ${entry.reason}  ${entry.confidence.toFixed(2)}   window x ${window.left} y ${window.top} ${window.width}x${window.height} (by ${panel.windowBy})${change}`,
            y: 39,
            size: 16,
            fill: entry.decision === 'convert' ? '#1a7f37' : '#9a6700',
          },
        ]),
        left: MARGIN,
        top,
      });
      const cells = [panel.original];
      if (previousEngine) {
        cells.push(
          panel.previous ??
            (await sharp({
              create: { width: panelWidth, height: panelHeight, channels: 3, background: DARK },
            })
              .png()
              .toBuffer()),
        );
      }
      cells.push(panel.result);
      cells.forEach((input, c) =>
        layers.push({ input, left: MARGIN + c * (panelWidth + GAP), top: top + LABEL_HEIGHT }),
      );
    }
    const raw = await sharp({
      create: { width: sheetWidth, height, channels: 3, background: '#f6f8fa' },
    })
      .composite(layers)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const name = `zoom-${String(index).padStart(2, '0')}.png`;
    const png = await encodeSheet(raw.data, raw.info.width, raw.info.height);
    await writeFile(join(OUT, name), png);
    sheets.push({
      name,
      rows: rows.map((panel) => ({
        label: panel.label,
        window: panel.window,
        windowBy: panel.windowBy,
      })),
      bytes: png.length,
    });
    console.log(`${name}  ${rows.length} cases  ${(png.length / 1024).toFixed(0)} kB`);
  }
  return sheets;
}

/** The verdicts the previous round recorded, by label; null when it left none. */
function previousVerdicts() {
  const file = join(ROOT, 'notes', 'review', PREVIOUS, 'results.json');
  if (!existsSync(file)) return null;
  return new Map(
    JSON.parse(readFileSync(file, 'utf8')).images.map((image) => [image.label, image]),
  );
}

/** Images whose verdict differs from the one the previous round recorded. */
function verdictChanges(entries, before) {
  if (!before) return null;
  const changed = [];
  let added = 0;
  for (const entry of entries) {
    // An image the previous round did not record is compared with the verdict
    // of that round's engine, when there is a build of it.
    const old = before.get(entry.label) ?? entry.previousVerdict;
    if (!before.has(entry.label)) added++;
    if (!old) continue;
    if (old.decision !== entry.decision || old.reason !== entry.reason)
      changed.push({ entry, old });
  }
  return { changed, added };
}

function strip(entry) {
  const {
    bytes: _bytes,
    variant: _variant,
    previousVariant: _previousVariant,
    previousVerdict: _previousVerdict,
    ...rest
  } = entry;
  void _bytes;
  void _variant;
  void _previousVariant;
  void _previousVerdict;
  return rest;
}

async function fixtureEntries() {
  const dir = join(ROOT, 'fixtures');
  const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8'));
  const entries = [];
  for (const name of Object.keys(expected)) {
    const bytes = await readFile(join(dir, name));
    const result = await classifyImage(bytes);
    entries.push({
      set: 'fixtures',
      label: `fixtures/${name}`,
      bytes,
      ...result,
      expected: expected[name],
      matchesExpected:
        expected[name].decision === result.decision && expected[name].reason === result.reason,
    });
  }
  return entries;
}

/** The images of this repository's README: what a visitor sees first. */
async function demoEntries() {
  const dir = join(ROOT, 'docs', 'images');
  const entries = [];
  for (const name of readdirSync(dir).sort()) {
    if (!/\.(png|jpe?g|webp|svg)$/i.test(name) || /\.dark\.[a-z]+$/i.test(name)) continue;
    const bytes = await readFile(join(dir, name));
    entries.push({
      set: 'demo',
      label: `docs/images/${name}`,
      bytes,
      ...(await classifyImage(bytes)),
    });
  }
  return entries;
}

async function corpusEntries() {
  const dir = join(ROOT, 'corpus');
  if (!existsSync(dir)) return { local: [], other: [] };
  const local = [];
  const other = [];
  for (const repo of readdirSync(dir).sort()) {
    const repoDir = join(dir, repo);
    if (!existsSync(join(repoDir, 'README.md'))) continue;
    const report = await run({
      cwd: repoDir,
      paths: ['README.md'],
      include: [],
      exclude: [],
      root: repoDir,
    });
    for (const image of report.images) {
      const { absolutePath, path, references, ...verdict } = image;
      const entry = {
        set: 'corpus',
        repo,
        label: `corpus/${repo}/${path}`,
        references,
        ...verdict,
      };
      if (absolutePath) local.push({ ...entry, bytes: await readFile(absolutePath) });
      else other.push(entry);
    }
  }
  return { local, other };
}

/** Even, order-stable sample across verdicts: round-robin over reason groups. */
function sample(entries, limit) {
  if (entries.length <= limit) return entries;
  const groups = new Map();
  for (const entry of entries) {
    const key = `${entry.decision} ${entry.reason}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  // Within a group, spread over repositories instead of exhausting one first.
  for (const [key, list] of groups) {
    const byRepo = new Map();
    for (const e of list) {
      if (!byRepo.has(e.repo)) byRepo.set(e.repo, []);
      byRepo.get(e.repo).push(e);
    }
    const spread = [];
    for (let i = 0; spread.length < list.length; i++)
      for (const q of byRepo.values()) if (q[i]) spread.push(q[i]);
    groups.set(key, spread);
  }
  const picked = new Set();
  for (let i = 0; picked.size < limit; i++) {
    let any = false;
    for (const list of groups.values()) {
      if (list[i] && picked.size < limit) {
        picked.add(list[i]);
        any = true;
      }
    }
    if (!any) break;
  }
  return entries.filter((e) => picked.has(e));
}

function countTable(entries) {
  const counts = new Map();
  for (const e of entries) {
    const key = `${e.decision} | ${e.reason}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const rows = [...counts.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return [
    '| 판정 | reason | 개수 |',
    '|---|---|---|',
    ...rows.map(([key, n]) => `| ${key} | ${n} |`),
  ].join('\n');
}

async function main() {
  // Sheets and results are regenerated; hand-written observations.md is kept.
  await mkdir(OUT, { recursive: true });
  for (const name of readdirSync(OUT))
    if (/^(fixtures|demo|corpus|zoom)-\d+\.png$/.test(name)) await rm(join(OUT, name));

  const fixtures = await fixtureEntries();
  const demo = await demoEntries();
  const corpus = await corpusEntries();
  const shown = sample(corpus.local, MAX_CORPUS_SHEETS * ROWS_PER_SHEET);
  const before = previousVerdicts();
  if (!previousEngine) console.log(`no ${PREV} engine build at ${PREVIOUS_ENGINE}`);
  await attachVariants([...fixtures, ...demo, ...corpus.local], before);

  const fixtureSheets = await writeSheets('fixtures', 'fixtures (synthetic, all shown)', fixtures);
  const demoSheets = await writeSheets(
    'demo',
    'demo (docs/images: the images of the README, as the classifier sees each file alone)',
    demo,
  );
  const corpusSheets = await writeSheets(
    'corpus',
    `corpus (real READMEs; ${shown.length} of ${corpus.local.length} local images${shown.length < corpus.local.length ? ', sampled evenly across verdicts' : ''})`,
    shown,
  );

  const zoomSheets = await writeZooms([...fixtures, ...demo, ...corpus.local]);
  const changes = verdictChanges([...fixtures, ...demo, ...corpus.local], before);

  const sheetOf = new Map();
  for (const sheet of [...fixtureSheets, ...demoSheets, ...corpusSheets])
    for (const label of sheet.rows) sheetOf.set(label, sheet.name);
  const all = [...fixtures, ...demo, ...corpus.local, ...corpus.other].map((e) => ({
    ...strip(e),
    sheet: sheetOf.get(e.label) ?? null,
  }));
  await writeFile(
    join(OUT, 'results.json'),
    JSON.stringify(
      {
        round: ROUND,
        settings: { bg: DARK, fg: '#f0f6fc', engine: 'selective' },
        previous: { round: PREVIOUS, engineBuild: previousEngine ? PREVIOUS_ENGINE : null },
        zooms: zoomSheets,
        counts: {
          fixtures: fixtures.length,
          demo: demo.length,
          corpusLocal: corpus.local.length,
          corpusNotLocal: corpus.other.length,
        },
        images: all,
      },
      null,
      2,
    ) + '\n',
  );

  const mismatches = fixtures.filter((f) => !f.matchesExpected);
  const borderline = [...fixtures, ...demo, ...corpus.local]
    .filter((e) => e.reason === 'uncertain' || (e.decision === 'convert' && e.confidence < 0.75))
    .sort((a, b) => (a.label < b.label ? -1 : 1));
  const observationsFile = join(OUT, 'observations.md');
  const observations = existsSync(observationsFile)
    ? readFileSync(observationsFile, 'utf8').trim()
    : '_아직 작성되지 않음 (observations.md)._';
  const row = ({ entry, old }) =>
    `| \`${entry.label}\` | ${old.decision} ${old.reason} ${Number(old.confidence).toFixed(2)} | ${entry.decision} ${entry.reason} ${entry.confidence.toFixed(2)}${entry.detail ? ` (${entry.detail})` : ''} | ${sheetOf.get(entry.label) ?? '-'} |`;
  const table = (rows) =>
    rows.length === 0
      ? '없음.'
      : ['| 이미지 | 이전 | 지금 | 시트 |', '|---|---|---|---|', ...rows.map(row)].join('\n');
  const toSkip = changes?.changed.filter(
    ({ entry, old }) => old.decision === 'convert' && entry.decision !== 'convert',
  );
  const toConvert = changes?.changed.filter(
    ({ entry, old }) => old.decision !== 'convert' && entry.decision === 'convert',
  );
  const otherChanges = changes?.changed.filter(
    ({ entry, old }) => (old.decision === 'convert') === (entry.decision === 'convert'),
  );
  // Converted in both rounds, with a variant that is not byte-identical.
  const variantChanged = [...fixtures, ...demo, ...corpus.local].filter(
    (e) =>
      e.decision === 'convert' &&
      e.previousVerdict?.decision === 'convert' &&
      e.variantChange &&
      !e.variantChange.same,
  );
  const variantSame = [...fixtures, ...demo, ...corpus.local].filter(
    (e) =>
      e.decision === 'convert' &&
      e.previousVerdict?.decision === 'convert' &&
      e.variantChange?.same,
  );
  const percent = (share) =>
    share === null || share === undefined
      ? '?'
      : share < 0.0001
        ? '<0.01%'
        : `${(share * 100).toFixed(2)}%`;
  const svgEngines = [...fixtures, ...demo, ...corpus.local].filter((e) => e.metrics?.svg);
  const guarded = [...fixtures, ...demo, ...corpus.local].filter((e) => e.metrics?.contrast);
  const guardHits = [...fixtures, ...demo, ...corpus.local].filter((e) =>
    (e.detail ?? '').includes('would lose contrast'),
  );
  const summary = [
    `# ${ROUND} 리뷰 요약`,
    '',
    '이 파일은 `scripts/review-sheets.mjs`가 만든다. "관찰" 절은 같은 폴더의 `observations.md`(사람이 쓴 것)를 그대로 옮긴 것이다.',
    '',
    '## 시트 읽는 법',
    '',
    `열은 왼쪽부터 (1) 원본/흰 배경 (2) 원본/다크 배경 (3) 변환 결과, skip이면 "SKIP" (4) skip된 이미지는 강제 변환 결과("FORCED"), 변환된 이미지는 ${PREV} 엔진의 결과. 변환 결과가 ${PREV}와 바이트까지 같으면 그림 대신 "same as ${PREV}"라고 적는다. ${PREV}에서는 skip이었던 이미지는 "${PREV}: SKIP (forced ${PREV})"로 표시하고 ${PREV} 엔진의 강제 변환을 보여 준다.`,
    '',
    previousEngine
      ? `${PREV} 엔진은 \`${PREVIOUS_ENGINE.replace(ROOT + '/', '')}\`의 빌드(${PREVIOUS} 마지막 커밋의 소스)다.`
      : `${PREV} 엔진 빌드가 없어 4열과 "변환 결과가 달라진 이미지" 절을 만들지 못했다.`,
    '',
    `확대 시트(\`zoom-NN.png\`, ${zoomSheets.reduce((n, sheet) => n + sheet.rows.length, 0)}건)는 400% 확대로 원본(흰 배경), ${PREV} 엔진 결과, 이번 엔진 결과(다크 배경)를 나란히 둔다. 창 위치는 손으로 고르지 않는다: 두 결과가 다르면 가장 많이 다른 곳("by difference"), 같으면 유지 영역의 윤곽·옅은 질감·그림자 픽셀이 가장 많은 곳("by outline")을 스크립트가 고른다. 예외는 라운드 지시가 이미지의 특정 부분을 지정한 경우("by checklist: …")로, 그 부분의 좌표를 스크립트(\`ZOOM_CASES\`)에 적어 두었다. SVG는 분석에 쓰는 렌더링 위에서 확대한다.`,
    '',
    ...zoomSheets.flatMap((sheet) =>
      sheet.rows.map(
        (r) =>
          `- ${sheet.name}: \`${r.label}\` (x ${r.window.left}, y ${r.window.top}, by ${r.windowBy})`,
      ),
    ),
    '',
    `## fixtures (${fixtures.length}장, 전부 시트에 있음)`,
    '',
    countTable(fixtures),
    '',
    mismatches.length === 0
      ? '기대 판정(`fixtures/expected.json`)과 전부 일치.'
      : `기대 판정과 다른 것: ${mismatches.map((m) => m.label).join(', ')}`,
    '',
    `## demo (README 이미지 ${demo.length}장, 전부 \`demo-NN.png\`에 있음)`,
    '',
    '`docs/images/`의 원본 이미지를 파일 하나씩 판별기에 넣은 결과다. README에서는 이 중 `hero.png`, `vs-invert.png`, `skips.png`, `hero-animated.gif`가 `darkreadme-ignore` 주석으로 제외되어 있다(설명용 그림이라 바꾸지 않는다). 여기 표는 주석이 없을 때의 판정이다.',
    '',
    countTable(demo),
    '',
    `## corpus (로컬 이미지 ${corpus.local.length}장 중 ${shown.length}장이 시트에 있음)`,
    '',
    countTable(corpus.local),
    '',
    `로컬 파일이 아닌 참조(원격 URL, 누락 등): ${corpus.other.length}건. 전부 skip/unsupported.`,
    '',
    `## ${PREVIOUS}과 판정이 달라진 이미지`,
    '',
    ...(changes === null
      ? [`\`notes/review/${PREVIOUS}/results.json\`이 없어 비교하지 못함.`]
      : [
          `${PREVIOUS}의 결과 파일에 없던 이미지(새 fixture, 데모 이미지, 새 corpus): ${changes.added}장${previousEngine ? `. 이 이미지들은 ${PREV} 엔진 빌드로 직접 판정해 비교했다` : ''}. decision 또는 reason이 달라진 이미지: ${changes.changed.length}장.`,
          '',
          `### convert → skip (새로 skip된 이미지, ${toSkip.length}장)`,
          '',
          table(toSkip),
          '',
          `### skip → convert (${toConvert.length}장)`,
          '',
          table(toConvert),
          '',
          `### 그 밖: decision은 같고 reason만 달라짐 (${otherChanges.length}장)`,
          '',
          table(otherChanges),
        ]),
    '',
    `## 변환 결과(픽셀)가 ${PREV}와 달라진 이미지`,
    '',
    ...(previousEngine
      ? [
          `두 라운드 모두 convert인 이미지 ${variantChanged.length + variantSame.length}장 중 ${variantSame.length}장은 변환 결과가 바이트까지 같고, 아래 ${variantChanged.length}장은 다르다. "달라진 픽셀"은 두 결과를 디코드해 비교한 비율이다(SVG는 분석용 렌더링 기준).`,
          '',
          variantChanged.length === 0
            ? '없음.'
            : [
                '| 이미지 | 달라진 픽셀 | 시트 |',
                '|---|---|---|',
                ...variantChanged.map(
                  (e) =>
                    `| \`${e.label}\` | ${percent(e.variantChange.changedShare)} | ${sheetOf.get(e.label) ?? '-'} |`,
                ),
              ].join('\n'),
        ]
      : [`${PREV} 엔진 빌드가 없어 비교하지 못함.`]),
    '',
    '## SVG: 어느 엔진으로 가는가',
    '',
    svgEngines.length === 0
      ? '해당 없음.'
      : [
          '| 이미지 | 판정 | 엔진 | 슬롯 | 위치 확인 | 유지 슬롯 | 비고 |',
          '|---|---|---|---|---|---|---|',
          ...svgEngines.map((e) => {
            const v = e.metrics.svg;
            return `| \`${e.label}\` | ${e.decision} ${e.reason} | ${v.engine} | ${v.slots} | ${v.locatedShare ?? '-'} | ${v.keptSlots ?? '-'} | ${v.fallback ?? (v.canvasIslands === false ? 'canvas islands 불가: 일반 래스터 규칙' : '')} |`;
          }),
        ].join('\n'),
    '',
    '## 대비 검사',
    '',
    `변환 후보 ${guarded.length}장에 대해 실행. "would lose contrast"로 skip된 이미지: ${guardHits.length}장${guardHits.length ? ` (${guardHits.map((e) => `\`${e.label}\``).join(', ')})` : ''}. 잃은 가장자리 비율이 가장 큰 5장:`,
    '',
    ...[...guarded]
      .sort((a, b) => b.metrics.contrast.lostShare - a.metrics.contrast.lostShare)
      .slice(0, 5)
      .map(
        (e) =>
          `- \`${e.label}\` — ${(e.metrics.contrast.lostShare * 100).toFixed(2)}% (강한 가장자리 ${e.metrics.contrast.strongEdges}개)`,
      ),
    '',
    '## 판별이 애매했던 사례 (자동 추출: uncertain 이거나 convert인데 confidence < 0.75)',
    '',
    borderline.length === 0
      ? '없음.'
      : borderline
          .map(
            (e) =>
              `- \`${e.label}\` — ${e.decision} ${e.reason} ${e.confidence.toFixed(2)}${e.detail ? ` (${e.detail})` : ''}${sheetOf.get(e.label) ? ` → ${sheetOf.get(e.label)}` : ' → 시트에 없음'}`,
          )
          .join('\n'),
    '',
    '## 관찰 (결과가 나쁜 사례 포함)',
    '',
    observations,
    '',
  ].join('\n');
  await writeFile(join(OUT, 'summary.md'), summary);
  console.log(
    `\nresults.json, summary.md and ${fixtureSheets.length + demoSheets.length + corpusSheets.length} + ${zoomSheets.length} sheets written to ${OUT}`,
  );
}

await main();
