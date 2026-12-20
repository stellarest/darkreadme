// Compares two snapshots made by `scripts/snapshot-verdicts.mjs` (an earlier
// build and this one) and writes the evidence under an output folder:
//
//   verdicts.json   every image whose decision or reason changed, the
//                   converted images whose variant bytes differ, and the
//                   counts of what stayed the same
//   verdicts.md     the same as tables (in Korean, like everything in notes/)
//   changed-NN.png  one sheet per changed image: the original on a white
//                   page, the original on the dark page, what the earlier
//                   build showed on the dark page and what this build shows
//
// Usage: node scripts/compare-verdicts.mjs <before.json> <after.json> <earlier dist> <this dist> <output folder>
//
//   node scripts/compare-verdicts.mjs .tmp/round-11/before.json .tmp/round-11/after.json \
//     .tmp/engine-r10/dist dist notes/review/round-11
//
// Nothing is curated: every changed image gets a sheet, in path order.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const [beforeArg, afterArg, earlierDist, thisDist, outArg] = process.argv.slice(2);
if (!outArg) {
  console.error(
    'usage: node scripts/compare-verdicts.mjs <before.json> <after.json> <earlier dist> <this dist> <output folder>',
  );
  process.exit(2);
}
const before = JSON.parse(await readFile(resolve(beforeArg), 'utf8')).images;
const after = JSON.parse(await readFile(resolve(afterArg), 'utf8')).images;
const load = async (dist) =>
  (await import(pathToFileURL(resolve(dist, 'index.js')).href)).classifyImage;
const classifyEarlier = await load(earlierDist);
const classifyNow = await load(thisDist);
const out = resolve(outArg);
await mkdir(out, { recursive: true });

const verdict = (v) =>
  `${v.decision} ${v.reason} ${v.confidence.toFixed(2)}${v.detail ? ` (${v.detail})` : ''}`;

const changed = [];
const variantDifferences = [];
const otherDifferences = [];
const onlyBefore = [];
const onlyAfter = [];
let same = 0;
let variantsCompared = 0;
for (const path of Object.keys(before).sort()) {
  const a = before[path];
  const b = after[path];
  if (!b) {
    onlyBefore.push(path);
    continue;
  }
  if (a.decision !== b.decision || a.reason !== b.reason) {
    changed.push({ path, before: a, after: b });
    continue;
  }
  same++;
  if (a.variantSha256 || b.variantSha256) {
    variantsCompared++;
    if (a.variantSha256 !== b.variantSha256) variantDifferences.push(path);
  }
  if (a.confidence !== b.confidence || a.detail !== b.detail)
    otherDifferences.push({ path, before: verdict(a), after: verdict(b) });
}
for (const path of Object.keys(after).sort()) if (!before[path]) onlyAfter.push(path);

// --- sheets ---------------------------------------------------------------------

const DARK = '#0d1117';
const TILE = 560;
const TILE_H = 420;
const PAD = 12;
const LABEL = 46;
const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function tile(image, background, title, note) {
  const fitted = await sharp(image, { density: 96 })
    .resize({ width: TILE - 2 * PAD, height: TILE_H - 2 * PAD, fit: 'inside' })
    .png()
    .toBuffer();
  const meta = await sharp(fitted).metadata();
  const label = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE}" height="${LABEL}">` +
      `<rect width="${TILE}" height="${LABEL}" fill="#30363d"/>` +
      `<text x="10" y="19" font-family="Helvetica, Arial, sans-serif" font-size="14" font-weight="700" fill="#ffffff">${escapeXml(title)}</text>` +
      `<text x="10" y="38" font-family="Helvetica, Arial, sans-serif" font-size="12" fill="#c9d1d9">${escapeXml(note)}</text></svg>`,
  );
  return sharp({
    create: { width: TILE, height: TILE_H + LABEL, channels: 4, background },
  })
    .composite([
      { input: label, left: 0, top: 0 },
      {
        input: fitted,
        left: Math.round((TILE - meta.width) / 2),
        top: LABEL + Math.round((TILE_H - meta.height) / 2),
      },
    ])
    .png()
    .toBuffer();
}

const sheets = [];
for (const [index, entry] of changed.entries()) {
  const input = await readFile(join(ROOT, entry.path));
  const earlier = await classifyEarlier(input, { variant: true });
  const now = await classifyNow(input, { variant: true });
  const shown = (result) => result.variant?.data ?? input;
  const how = (result) =>
    result.variant ? 'dark variant' : 'SKIP: the original is shown as it is';
  const tiles = [
    await tile(input, '#ffffff', 'original, white page', entry.path),
    await tile(
      input,
      DARK,
      'original, dark page',
      'what a dark-mode reader sees without a variant',
    ),
    await tile(shown(earlier), DARK, `earlier build: ${how(earlier)}`, verdict(entry.before)),
    await tile(shown(now), DARK, `this build: ${how(now)}`, verdict(entry.after)),
  ];
  const name = `changed-${String(index + 1).padStart(2, '0')}.png`;
  await sharp({
    create: {
      width: 2 * TILE + 3 * PAD,
      height: 2 * (TILE_H + LABEL) + 3 * PAD,
      channels: 4,
      background: '#6e7681',
    },
  })
    .composite(
      tiles.map((input, k) => ({
        input,
        left: PAD + (k % 2) * (TILE + PAD),
        top: PAD + Math.floor(k / 2) * (TILE_H + LABEL + PAD),
      })),
    )
    .png()
    .toFile(join(out, name));
  sheets.push(name);
}

// --- the class this comparison is about: an opaque body on a transparent canvas --

const share = (v) => (v === undefined ? '' : v.toFixed(2));
const panels = [];
for (const path of Object.keys(after).sort()) {
  const m = after[path].metrics;
  if (!m || m.borderTransparentShare < 0.5) continue;
  // Most of the image is covered, or a dark panel was found.
  if (m.visibleShare < 0.5 && !(m.darkPage?.panels > 0)) continue;
  panels.push({ path, before: before[path], after: after[path], metrics: m });
}

const result = {
  before: beforeArg,
  after: afterArg,
  compared: Object.keys(before).length - onlyBefore.length,
  sameVerdict: same,
  variantsCompared,
  variantsIdentical: variantsCompared - variantDifferences.length,
  changed: changed.map((c, i) => ({
    path: c.path,
    before: verdict(c.before),
    after: verdict(c.after),
    darkPage: c.after.metrics?.darkPage ?? null,
    sheet: sheets[i],
  })),
  variantDifferences,
  confidenceOrDetailDifferences: otherDifferences,
  onlyBefore,
  onlyAfter,
};
await writeFile(join(out, 'verdicts.json'), JSON.stringify(result, null, 2) + '\n');

const md = [
  '# 판정 비교',
  '',
  `- 이전 빌드 스냅숏: \`${beforeArg}\`, 새 빌드 스냅숏: \`${afterArg}\``,
  `- 양쪽에 다 있는 이미지: ${result.compared}장`,
  `- 판정(decision·reason)이 같은 이미지: ${same}장`,
  `- 그중 변형이 있는 이미지: ${variantsCompared}장, 변형 SHA-256이 같은 것: ${result.variantsIdentical}장, 다른 것: ${variantDifferences.length}장`,
  `- 판정은 같고 신뢰도나 detail만 다른 이미지: ${otherDifferences.length}장`,
  `- 판정이 바뀐 이미지: ${changed.length}장`,
  '',
  '## 판정이 바뀐 이미지 (전부)',
  '',
  '| 시트 | 이미지 | 이전 | 새 판정 | 잃는 대비 | 어두운 판 |',
  '|---|---|---|---|---|---|',
  ...result.changed.map(
    (c) =>
      `| ${c.sheet} | \`${c.path}\` | ${c.before} | ${c.after} | ${share(c.darkPage?.lostShare)} | ${share(c.darkPage?.panelShare)} |`,
  ),
  '',
  '## 변형 바이트가 달라진 이미지',
  '',
  ...(variantDifferences.length ? variantDifferences.map((p) => `- \`${p}\``) : ['없음.']),
  '',
  '## 판정은 같고 신뢰도나 detail만 다른 이미지',
  '',
  ...(otherDifferences.length
    ? otherDifferences.map((d) => `- \`${d.path}\`: ${d.before} → ${d.after}`)
    : ['없음.']),
  '',
  '## 투명 캔버스 위의 불투명한 판 (새 빌드 기준, 전부)',
  '',
  '테두리의 절반 이상이 투명하고, 보이는 픽셀이 이미지의 절반 이상이거나 어두운 판이 발견된 이미지.',
  '',
  '| 이미지 | 이전 | 새 판정 | 보이는 비율 | 밝은 비율 | 어두운 비율 | 어두운 판 | 잃는 대비 |',
  '|---|---|---|---|---|---|---|---|',
  ...panels.map(
    (p) =>
      `| \`${p.path}\` | ${p.before ? verdict(p.before) : '(없음)'} | ${verdict(p.after)} | ${share(p.metrics.visibleShare)} | ${share(p.metrics.lightShare)} | ${share(p.metrics.dimShare)} | ${share(p.metrics.darkPage?.panelShare)} | ${share(p.metrics.darkPage?.lostShare)} |`,
  ),
  '',
  ...(onlyAfter.length
    ? [
        '## 새 빌드 스냅숏에만 있는 이미지',
        '',
        ...onlyAfter.map((p) => `- \`${p}\`: ${verdict(after[p])}`),
        '',
      ]
    : []),
  ...(onlyBefore.length
    ? ['## 이전 빌드 스냅숏에만 있는 이미지', '', ...onlyBefore.map((p) => `- \`${p}\``), '']
    : []),
];
await writeFile(join(out, 'verdicts.md'), md.join('\n'));
console.log(
  `${result.compared} images: ${same} same verdict, ${changed.length} changed, ` +
    `${result.variantsIdentical}/${variantsCompared} variants identical -> ${outArg}`,
);
