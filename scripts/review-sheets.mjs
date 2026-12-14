// Builds the review evidence for a round: contact sheets, results.json and
// summary.md under notes/review/<round>/ (git-ignored).
//
// Usage: npm run review [-- <round> [<previous round>]]   (default: round-2a round-1)
//
// Each sheet row is one image. Columns, left to right:
//   1. original on a white page (#ffffff)
//   2. original on the dark page (#0d1117): what GitHub dark-mode users see today
//   3. the dark variant on the dark page, or "SKIP" when the classifier skips
//   4. skipped images: the conversion forced anyway ("FORCED"), to judge the
//      skip; converted images: the result of the v1 engine ("v1"), to judge
//      the selective engine against it
//
// Zoom sheets (zoom-NN.png) show boundary-critical cases at 400%: the
// original next to the v2 result. The window of each case is not picked by
// hand: it is the one with the most kept-region outline and shadow pixels.
//
// Nothing here is curated: fixtures are all shown, corpus images are all
// shown while they fit (otherwise sampled evenly across verdicts in a fixed
// order), and results are never retouched.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import {
  analyzeRegions,
  classifyImage,
  convertImage,
  createBaseMapping,
  createDarkTransform,
  decodeRgba,
  run,
} from '../dist/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROUND = process.argv[2] ?? 'round-2a';
const PREVIOUS = process.argv[3] ?? 'round-1';
const OUT = join(ROOT, 'notes', 'review', ROUND);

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
// the round; the window inside each image is chosen by `zoomWindow`.
const ZOOM_SCALE = 4;
const ZOOM_WIDTH = 232;
const ZOOM_HEIGHT = 132;
const ZOOMS_PER_SHEET = 3;
const ZOOM_CASES = [
  'corpus/tikv__tikv/images/tikv-logo.png',
  'corpus/donnemartin__system-design-primer/images/jj3A5N8.png',
  'corpus/donnemartin__system-design-primer/images/OfVllex.png',
  'corpus/donnemartin__system-design-primer/images/4edXG0T.png',
  'corpus/donnemartin__system-design-primer/images/MzExP06.png',
  'corpus/donnemartin__system-design-primer/images/IOyLj4i.jpg',
  'corpus/donnemartin__system-design-primer/images/JdAsdvG.jpg',
  'corpus/openai__CLIP/CLIP.png',
  'corpus/karpathy__minGPT/mingpt.jpg',
  'corpus/traefik__traefik/docs/content/assets/img/traefik-architecture.png',
  'corpus/dapr__dapr/img/overview.png',
  'corpus/donnemartin__system-design-primer/images/yB5SYwm.png',
  'corpus/donnemartin__system-design-primer/images/krAHLGg.png',
  'corpus/donnemartin__system-design-primer/images/C9ioGtn.png',
  'corpus/donnemartin__system-design-primer/images/54GYsSx.png',
  'corpus/lllyasviel__ControlNet/github_page/p21.png',
  'corpus/google-research__vision_transformer/vit_figure.png',
  'corpus/facebookresearch__detr/.github/DETR.png',
  'fixtures/diagram-highlight.png',
  'fixtures/screenshot-shadow.png',
  'fixtures/diagram-clipart.png',
  'fixtures/diagram-boxes-transparent.png',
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

async function rowCells(entry) {
  const bytes = entry.bytes;
  const cells = [await cell(bytes, WHITE), await cell(bytes, DARK)];
  const tryConvert = async (t, options = {}) => {
    try {
      return (await convertImage(bytes, t, options)).data;
    } catch (error) {
      return String(error.message ?? error);
    }
  };
  if (entry.decision === 'convert') {
    const variant = await tryConvert(transform);
    cells.push(
      typeof variant === 'string'
        ? await cell(null, DARK, `FAILED: ${variant.slice(0, 40)}`, '#ff7b72')
        : await cell(variant, DARK),
    );
    const v1 = await tryConvert(transform, { engine: 'uniform' });
    cells.push(
      typeof v1 === 'string'
        ? await cell(null, DARK, 'n/a')
        : await cell(v1, DARK, /\.svg$/i.test(entry.label) ? 'v1 (SVG: same engine)' : 'v1'),
    );
  } else {
    cells.push(await cell(null, DARK, 'SKIP'));
    const forced = await tryConvert(transform);
    cells.push(
      typeof forced === 'string'
        ? await cell(null, DARK, 'cannot force')
        : await cell(forced, DARK, 'FORCED', '#d29922'),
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
            text: 'columns: 1 original on white | 2 original on dark | 3 v2 dark variant, or SKIP | 4 skipped: v2 forced (FORCED); converted: v1 engine (v1)',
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
 * The window of the image with the most to judge: outline pixels of kept
 * regions count most, then shadow pixels; an image with neither gets the
 * window with the most ink edges.
 */
function zoomWindow(image, plan) {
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
      if (x + 1 < width && plan.keep[i] !== plan.keep[i + 1]) score += 8;
      if (y + 1 < height && plan.keep[i] !== plan.keep[i + width]) score += 8;
      if (overridden[i]) score += 2;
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
  for (const label of ZOOM_CASES) {
    const entry = byLabel.get(label);
    if (!entry || /\.svg$/i.test(entry.label)) {
      console.log(`zoom: ${label} is not available`);
      continue;
    }
    let image;
    let variant;
    try {
      image = await decodeRgba(entry.bytes);
      variant = (await convertImage(entry.bytes, transform)).data;
    } catch (error) {
      console.log(`zoom: ${label}: ${String(error.message ?? error)}`);
      continue;
    }
    const window = zoomWindow(image, analyzeRegions(image, base));
    const crop = (bytes, background) =>
      sharp(bytes)
        .rotate()
        .ensureAlpha()
        .extract(window)
        .resize(window.width * ZOOM_SCALE, window.height * ZOOM_SCALE, { kernel: 'nearest' })
        .flatten({ background })
        .png()
        .toBuffer();
    panels.push({
      label,
      entry,
      window,
      original: await crop(entry.bytes, WHITE),
      result: await crop(variant, DARK),
    });
  }
  const panelWidth = ZOOM_WIDTH * ZOOM_SCALE;
  const panelHeight = ZOOM_HEIGHT * ZOOM_SCALE;
  const sheetWidth = 2 * MARGIN + 2 * panelWidth + GAP;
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
            text: 'left: original on white | right: v2 result on dark (forced when the verdict is SKIP). Window: most kept-region outline and shadow pixels.',
            y: 46,
            size: 15,
            fill: '#59636e',
          },
        ]),
        left: MARGIN,
        top: 0,
      },
    ];
    rows.forEach((panel, r) => {
      const top = HEADER_HEIGHT + r * rowHeight;
      const { entry, window } = panel;
      layers.push({
        input: textSvg(sheetWidth - 2 * MARGIN, LABEL_HEIGHT, [
          { text: panel.label, y: 18, size: 16, weight: 700 },
          {
            text: `${entry.decision.toUpperCase()}  ${entry.reason}  ${entry.confidence.toFixed(2)}   window x ${window.left} y ${window.top} ${window.width}x${window.height}`,
            y: 39,
            size: 16,
            fill: entry.decision === 'convert' ? '#1a7f37' : '#9a6700',
          },
        ]),
        left: MARGIN,
        top,
      });
      layers.push({ input: panel.original, left: MARGIN, top: top + LABEL_HEIGHT });
      layers.push({
        input: panel.result,
        left: MARGIN + panelWidth + GAP,
        top: top + LABEL_HEIGHT,
      });
    });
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
      rows: rows.map((panel) => ({ label: panel.label, window: panel.window })),
      bytes: png.length,
    });
    console.log(`${name}  ${rows.length} cases  ${(png.length / 1024).toFixed(0)} kB`);
  }
  return sheets;
}

/** Images whose verdict differs from the one the previous round recorded. */
function verdictChanges(entries) {
  const file = join(ROOT, 'notes', 'review', PREVIOUS, 'results.json');
  if (!existsSync(file)) return null;
  const before = new Map(
    JSON.parse(readFileSync(file, 'utf8')).images.map((image) => [image.label, image]),
  );
  const changed = [];
  let added = 0;
  for (const entry of entries) {
    const old = before.get(entry.label);
    if (!old) {
      added++;
      continue;
    }
    if (old.decision !== entry.decision || old.reason !== entry.reason)
      changed.push({ entry, old });
  }
  return { changed, added };
}

function strip(entry) {
  const { bytes: _bytes, ...rest } = entry;
  void _bytes;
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
    if (/^(fixtures|corpus|zoom)-\d+\.png$/.test(name)) await rm(join(OUT, name));

  const fixtures = await fixtureEntries();
  const corpus = await corpusEntries();
  const shown = sample(corpus.local, MAX_CORPUS_SHEETS * ROWS_PER_SHEET);

  const fixtureSheets = await writeSheets('fixtures', 'fixtures (synthetic, all shown)', fixtures);
  const corpusSheets = await writeSheets(
    'corpus',
    `corpus (real READMEs; ${shown.length} of ${corpus.local.length} local images${shown.length < corpus.local.length ? ', sampled evenly across verdicts' : ''})`,
    shown,
  );

  const zoomSheets = await writeZooms([...fixtures, ...corpus.local]);
  const changes = verdictChanges([...fixtures, ...corpus.local]);

  const sheetOf = new Map();
  for (const sheet of [...fixtureSheets, ...corpusSheets])
    for (const label of sheet.rows) sheetOf.set(label, sheet.name);
  const all = [...fixtures, ...corpus.local, ...corpus.other].map((e) => ({
    ...strip(e),
    sheet: sheetOf.get(e.label) ?? null,
  }));
  await writeFile(
    join(OUT, 'results.json'),
    JSON.stringify(
      {
        round: ROUND,
        settings: { bg: DARK, fg: '#f0f6fc', engine: 'selective' },
        zooms: zoomSheets,
        counts: {
          fixtures: fixtures.length,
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
  const borderline = [...fixtures, ...corpus.local]
    .filter((e) => e.reason === 'uncertain' || (e.decision === 'convert' && e.confidence < 0.75))
    .sort((a, b) => (a.label < b.label ? -1 : 1));
  const observationsFile = join(OUT, 'observations.md');
  const observations = existsSync(observationsFile)
    ? readFileSync(observationsFile, 'utf8').trim()
    : '_아직 작성되지 않음 (observations.md)._';
  const summary = [
    `# ${ROUND} 리뷰 요약`,
    '',
    '이 파일은 `scripts/review-sheets.mjs`가 만든다. "관찰" 절은 같은 폴더의 `observations.md`(사람이 쓴 것)를 그대로 옮긴 것이다.',
    '',
    '## 시트 읽는 법',
    '',
    '열은 왼쪽부터 (1) 원본/흰 배경 (2) 원본/다크 배경 (3) v2 변환 결과, skip이면 "SKIP" (4) skip된 이미지는 v2 강제 변환 결과("FORCED"), 변환된 이미지는 v1 엔진 결과("v1"). SVG는 v1 엔진 그대로다.',
    '',
    `확대 시트(\`zoom-NN.png\`, ${zoomSheets.reduce((n, sheet) => n + sheet.rows.length, 0)}건)는 400% 확대로 원본(흰 배경)과 v2 결과(다크 배경)를 나란히 둔다. 창 위치는 손으로 고르지 않고, 유지 영역의 윤곽과 그림자 픽셀이 가장 많은 곳을 스크립트가 고른다.`,
    '',
    ...zoomSheets.flatMap((sheet) =>
      sheet.rows.map(
        (row) => `- ${sheet.name}: \`${row.label}\` (x ${row.window.left}, y ${row.window.top})`,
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
    `## corpus (로컬 이미지 ${corpus.local.length}장 중 ${shown.length}장이 시트에 있음)`,
    '',
    countTable(corpus.local),
    '',
    `로컬 파일이 아닌 참조(원격 URL, 누락 등): ${corpus.other.length}건. 전부 skip/unsupported.`,
    '',
    `## ${PREVIOUS}과 판정이 달라진 이미지`,
    '',
    changes === null
      ? `\`notes/review/${PREVIOUS}/results.json\`이 없어 비교하지 못함.`
      : [
          `${PREVIOUS}에 없던 이미지(새 fixture, 새 corpus): ${changes.added}장. 아래는 양쪽에 다 있는 이미지 중 decision 또는 reason이 달라진 ${changes.changed.length}장.`,
          '',
          '| 이미지 | 이전 | 지금 | 시트 |',
          '|---|---|---|---|',
          ...changes.changed.map(
            ({ entry, old }) =>
              `| \`${entry.label}\` | ${old.decision} ${old.reason} ${Number(old.confidence).toFixed(2)} | ${entry.decision} ${entry.reason} ${entry.confidence.toFixed(2)} | ${sheetOf.get(entry.label) ?? '-'} |`,
          ),
        ].join('\n'),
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
    `\nresults.json, summary.md and ${fixtureSheets.length + corpusSheets.length} + ${zoomSheets.length} sheets written to ${OUT}`,
  );
}

await main();
