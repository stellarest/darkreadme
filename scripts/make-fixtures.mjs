// Generates the synthetic evaluation images in fixtures/.
//
// Everything is drawn here from scratch (SVG rasterized by sharp, or pixels
// computed procedurally), so the fixtures carry no third-party copyright.
// The generated files are committed: text rendering depends on the fonts of
// the machine that ran this script, so do not expect byte-identical output
// elsewhere. Re-run with `npm run fixtures` only when a fixture changes.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import sharp from 'sharp';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const FONT = 'Helvetica, Arial, sans-serif';

const svgDoc = (w, h, body, attrs = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"${attrs}>${body}</svg>`;
const render = (svg) => sharp(Buffer.from(svg));
const save = (name, data) => writeFile(join(OUT, name), data);

// --- deterministic noise ----------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function valueNoise(seed, size = 256) {
  const rand = mulberry32(seed);
  const grid = Float64Array.from({ length: size * size }, () => rand());
  const at = (x, y) => grid[(((y % size) + size) % size) * size + (((x % size) + size) % size)];
  return (x, y) => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
    const bottom = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
    return top + (bottom - top) * sy;
  };
}

function fbm(noise, x, y, octaves = 5) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise(x * freq, y * freq);
    amp *= 0.5;
    freq *= 2;
  }
  return sum;
}

/** A landscape that has the statistics of a photograph: gradients, texture, grain. */
function photoPixels(w, h, seed = 7) {
  const noise = valueNoise(seed);
  const detail = valueNoise(seed + 1);
  const rand = mulberry32(seed + 2);
  const data = Buffer.alloc(w * h * 3);
  const mix = (a, b, t) => a + (b - a) * t;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const v = y / h;
      // sky: deep blue to warm horizon, with clouds
      const horizon = Math.min(1, v / 0.62);
      let r = mix(40, 235, horizon ** 1.6);
      let g = mix(90, 170, horizon ** 1.3);
      let b = mix(170, 120, horizon ** 1.1);
      const cloud = Math.max(0, fbm(noise, u * 5, v * 9 + 3) - 0.45) * 2.4;
      r = mix(r, 250, cloud);
      g = mix(g, 240, cloud);
      b = mix(b, 235, cloud);
      const sun = Math.exp(-(((u - 0.72) * 3) ** 2 + ((v - 0.5) * 4) ** 2));
      r += 70 * sun;
      g += 50 * sun;
      b += 10 * sun;
      // three mountain ridges, nearer ones darker and more textured
      for (let layer = 0; layer < 3; layer++) {
        const ridge =
          0.5 + layer * 0.13 - 0.22 * fbm(noise, u * (2 + layer) + layer * 17, layer * 5, 5);
        if (v > ridge) {
          const depth = (v - ridge) / (1 - ridge);
          const tex = fbm(detail, u * 40 + layer * 9, v * 40, 4) - 0.5;
          const shade = 1 - layer * 0.25;
          r = mix(96, 34, depth) * shade + tex * 70;
          g = mix(110, 60, depth) * shade + tex * 80;
          b = mix(130, 44, depth) * shade + tex * 50;
        }
      }
      const grain = (rand() - 0.5) * 14;
      const i = (y * w + x) * 3;
      data[i] = Math.max(0, Math.min(255, r + grain));
      data[i + 1] = Math.max(0, Math.min(255, g + grain));
      data[i + 2] = Math.max(0, Math.min(255, b + grain));
    }
  }
  return sharp(data, { raw: { width: w, height: h, channels: 3 } });
}

/**
 * The same landscape washed out toward white: a product photo on a white
 * backdrop. `strength` is the share of the original contrast that is left.
 */
async function palePhotoHref(w, h, seed, strength) {
  const { data } = await photoPixels(w, h, seed).raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i++) data[i] = Math.round(255 - (255 - data[i]) * strength);
  const png = await sharp(data, { raw: { width: w, height: h, channels: 3 } })
    .png()
    .toBuffer();
  return `data:image/png;base64,${png.toString('base64')}`;
}

// --- drawings ---------------------------------------------------------------

const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const text = (x, y, s, { size = 15, fill = '#000', weight = 400, anchor = 'start' } = {}) =>
  `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}" fill="${fill}">${escapeXml(s)}</text>`;

function flowchart({
  bg = '#ffffff',
  ink = '#000000',
  fill = '#ffffff',
  accent = '#0969da',
  label = ink,
} = {}) {
  const box = (x, y, w, h, s) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${fill}" stroke="${ink}" stroke-width="2"/>` +
    text(x + w / 2, y + h / 2 + 5, s, { anchor: 'middle', fill: label });
  const arrow = (x1, y1, x2, y2) =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${ink}" stroke-width="2" marker-end="url(#arrow)"/>`;
  return (
    `<defs><marker id="arrow" markerWidth="10" markerHeight="8" refX="9" refY="4" orient="auto"><path d="M0,0 L10,4 L0,8 z" fill="${ink}"/></marker></defs>` +
    (bg ? `<rect width="640" height="400" fill="${bg}"/>` : '') +
    box(40, 40, 150, 56, 'Markdown files') +
    box(245, 40, 150, 56, 'Discover') +
    box(450, 40, 150, 56, 'Classify') +
    arrow(190, 68, 243, 68) +
    arrow(395, 68, 448, 68) +
    `<path d="M525,150 L600,200 L525,250 L450,200 z" fill="${fill}" stroke="${ink}" stroke-width="2"/>` +
    text(525, 205, 'convert?', { anchor: 'middle', fill: label }) +
    arrow(525, 96, 525, 148) +
    box(245, 172, 150, 56, 'Transform') +
    box(40, 172, 150, 56, 'Dark variant') +
    arrow(450, 200, 397, 200) +
    arrow(245, 200, 192, 200) +
    box(450, 300, 150, 56, 'Skip, say why') +
    arrow(525, 250, 525, 298) +
    text(408, 190, 'yes', { size: 13, fill: accent }) +
    text(535, 280, 'no', { size: 13, fill: accent }) +
    text(40, 330, 'Every image gets a decision, a reason and a confidence.', {
      size: 13,
      fill: label,
    }) +
    text(40, 352, 'Skipped images are never touched.', { size: 13, fill: label })
  );
}

function chart() {
  const colors = ['#1f77b4', '#ff7f0e', '#2ca02c', '#d62728'];
  const groups = [
    [120, 80, 150, 60],
    [90, 140, 110, 100],
    [160, 100, 70, 130],
    [70, 170, 130, 90],
  ];
  let body = `<rect width="640" height="400" fill="#fff"/>`;
  for (let i = 0; i <= 4; i++) {
    const y = 330 - i * 60;
    body += `<line x1="70" y1="${y}" x2="610" y2="${y}" stroke="#e5e7eb" stroke-width="1"/>`;
    body += text(60, y + 4, String(i * 50), { size: 12, fill: '#57606a', anchor: 'end' });
  }
  groups.forEach((values, gi) => {
    values.forEach((v, si) => {
      const x = 95 + gi * 130 + si * 24;
      body += `<rect x="${x}" y="${330 - v * 1.2}" width="20" height="${v * 1.2}" fill="${colors[si]}"/>`;
    });
    body += text(95 + gi * 130 + 46, 350, `Q${gi + 1}`, {
      size: 12,
      fill: '#57606a',
      anchor: 'middle',
    });
  });
  body += `<polyline points="141,210 271,150 401,190 531,110" fill="none" stroke="#9467bd" stroke-width="2.5"/>`;
  for (const [x, y] of [
    [141, 210],
    [271, 150],
    [401, 190],
    [531, 110],
  ])
    body += `<circle cx="${x}" cy="${y}" r="4" fill="#9467bd"/>`;
  body += `<line x1="70" y1="330" x2="610" y2="330" stroke="#24292f" stroke-width="1.5"/><line x1="70" y1="80" x2="70" y2="330" stroke="#24292f" stroke-width="1.5"/>`;
  ['alpha', 'beta', 'gamma', 'delta'].forEach((name, i) => {
    body +=
      `<rect x="${90 + i * 110}" y="30" width="12" height="12" fill="${colors[i]}"/>` +
      text(108 + i * 110, 41, name, { size: 13, fill: '#24292f' });
  });
  body += text(320, 385, 'Requests per quarter', { size: 13, fill: '#24292f', anchor: 'middle' });
  return body;
}

function uiLight({ photoHref = null } = {}) {
  let body =
    `<rect width="720" height="450" fill="#ffffff"/>` +
    `<rect width="720" height="48" fill="#f6f8fa"/><line x1="0" y1="48" x2="720" y2="48" stroke="#d0d7de"/>` +
    `<circle cx="28" cy="24" r="10" fill="#24292f"/>` +
    text(50, 29, 'acme / widgets', { size: 14, weight: 600, fill: '#24292f' }) +
    `<rect x="600" y="12" width="96" height="26" rx="6" fill="#2da44e"/>` +
    text(648, 30, 'New issue', { size: 12, weight: 600, fill: '#ffffff', anchor: 'middle' }) +
    `<rect x="0" y="49" width="180" height="401" fill="#f6f8fa"/><line x1="180" y1="49" x2="180" y2="450" stroke="#d0d7de"/>`;
  ['Code', 'Issues', 'Pull requests', 'Actions', 'Settings'].forEach((s, i) => {
    if (i === 1)
      body += `<rect x="8" y="${62 + i * 34}" width="164" height="28" rx="6" fill="#ddf4ff"/>`;
    body += text(20, 81 + i * 34, s, { size: 13, fill: i === 1 ? '#0969da' : '#24292f' });
  });
  if (photoHref) {
    body += `<rect x="204" y="68" width="492" height="230" rx="6" fill="#ffffff" stroke="#d0d7de"/>`;
    body += `<image x="216" y="80" width="300" height="206" preserveAspectRatio="none" xlink:href="${photoHref}"/>`;
    body += text(532, 100, 'Release photo', { size: 14, weight: 600, fill: '#24292f' });
    body += text(532, 124, 'Taken at the launch', { size: 12, fill: '#57606a' });
    body += text(532, 142, 'event last spring.', { size: 12, fill: '#57606a' });
  } else {
    for (let i = 0; i < 4; i++) {
      const y = 68 + i * 58;
      body += `<rect x="204" y="${y}" width="492" height="50" rx="6" fill="#ffffff" stroke="#d0d7de"/>`;
      body += `<circle cx="226" cy="${y + 25}" r="7" fill="${i % 2 ? '#8250df' : '#1a7f37'}"/>`;
      body += text(
        244,
        y + 22,
        [
          'Crash when the cache is cold',
          'Add retry with backoff',
          'Docs: fix typo in setup guide',
          'Slow startup on Windows',
        ][i],
        { size: 13, weight: 600, fill: '#24292f' },
      );
      body += text(244, y + 40, `#${128 - i} opened ${i + 2} days ago`, {
        size: 11,
        fill: '#57606a',
      });
      body += `<rect x="610" y="${y + 14}" width="64" height="20" rx="10" fill="${['#ffebe9', '#ddf4ff', '#fff8c5', '#dafbe1'][i]}" stroke="${['#ff818266', '#54aeff66', '#d4a72c66', '#4ac26b66'][i]}"/>`;
      body += text(642, y + 28, ['bug', 'feature', 'docs', 'perf'][i], {
        size: 11,
        fill: ['#cf222e', '#0969da', '#9a6700', '#1a7f37'][i],
        anchor: 'middle',
      });
    }
  }
  body +=
    `<rect x="204" y="320" width="330" height="32" rx="6" fill="#ffffff" stroke="#d0d7de"/>` +
    text(216, 341, 'Search all issues', { size: 13, fill: '#8c959f' }) +
    `<rect x="546" y="320" width="150" height="32" rx="6" fill="#0969da"/>` +
    text(621, 341, 'Search', { size: 13, weight: 600, fill: '#ffffff', anchor: 'middle' }) +
    text(204, 392, 'Showing 4 of 128 open issues, sorted by newest.', {
      size: 12,
      fill: '#57606a',
    });
  return body;
}

function highlightDiagram() {
  return (
    `<rect width="640" height="400" fill="#ffffff"/>` +
    text(40, 50, 'Release checklist', { size: 22, weight: 700 }) +
    `<rect x="36" y="74" width="330" height="26" fill="#ffff00"/>` +
    text(40, 93, 'Do not merge before the freeze ends', { size: 16 }) +
    `<rect x="36" y="112" width="250" height="26" fill="#fff59d"/>` +
    text(40, 131, 'Ask the on-call engineer first', { size: 16 }) +
    [
      ['#dbeafe', '#1d4ed8', 'Build'],
      ['#dcfce7', '#15803d', 'Test'],
      ['#fce7f3', '#be185d', 'Review'],
      ['#ffedd5', '#c2410c', 'Deploy'],
    ]
      .map(
        ([fill, stroke, label], i) =>
          `<rect x="${40 + i * 145}" y="170" width="125" height="64" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="2"/>` +
          text(40 + i * 145 + 62, 208, label, { size: 16, anchor: 'middle' }),
      )
      .join('') +
    [
      ['#ffa500', 'warning'],
      ['#00e676', 'passing'],
      ['#00e5ff', 'info'],
      ['#ffeb3b', 'pending'],
    ]
      .map(
        ([fill, label], i) =>
          `<rect x="${40 + i * 145}" y="270" width="125" height="40" rx="20" fill="${fill}"/>` +
          text(40 + i * 145 + 62, 296, label, { size: 15, anchor: 'middle' }),
      )
      .join('') +
    text(40, 360, 'Highlighter yellow, pastel fills and vivid chips must stay readable.', {
      size: 13,
      fill: '#57606a',
    })
  );
}

function thinText() {
  let body = `<rect width="640" height="400" fill="#ffffff"/>`;
  const lines = [
    'The quick brown fox jumps over the lazy dog. 0123456789',
    'Sphinx of black quartz, judge my vow; pack my box with five dozen liquor jugs.',
    'Thin strokes and hairlines are where halos and banding show first.',
    'il1| O0o rn m  .,:; ()[]{}  -- == != <= >= => ->',
  ];
  let y = 40;
  for (const size of [9, 10, 11, 12, 14]) {
    for (const s of lines.slice(0, size > 11 ? 2 : 4)) {
      body += text(30, y, s, { size, weight: 300, fill: '#24292f' });
      y += size + 7;
    }
    y += 6;
  }
  for (let i = 0; i < 12; i++) {
    body += `<line x1="${40 + i * 48}" y1="330" x2="${70 + i * 48}" y2="380" stroke="#000" stroke-width="${0.25 + i * 0.125}"/>`;
  }
  body += `<circle cx="590" cy="60" r="34" fill="none" stroke="#000" stroke-width="0.6"/><circle cx="590" cy="60" r="24" fill="none" stroke="#57606a" stroke-width="0.4"/>`;
  return body;
}

const wordmark = (ink, mark = ink) =>
  `<path d="M24,20 h44 a12,12 0 0 1 12,12 v44 a12,12 0 0 1 -12,12 h-44 a12,12 0 0 1 -12,-12 v-44 a12,12 0 0 1 12,-12 z M34,40 v28 h10 a14,14 0 0 0 0,-28 z" fill="${mark}" fill-rule="evenodd"/>` +
  text(100, 70, 'darkreadme', { size: 46, weight: 700, fill: ink });

function gradientBanner() {
  return (
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c3aed"/><stop offset="0.5" stop-color="#db2777"/><stop offset="1" stop-color="#f59e0b"/></linearGradient></defs>` +
    `<rect width="800" height="240" fill="url(#g)"/>` +
    text(400, 120, 'Ship faster', { size: 64, weight: 800, fill: '#ffffff', anchor: 'middle' }) +
    text(400, 165, 'A banner made for any theme', { size: 22, fill: '#ffffff', anchor: 'middle' })
  );
}

function screenshotWithShadow() {
  // A light window floating on a transparent canvas with a soft drop shadow,
  // as macOS window captures look.
  return (
    `<defs><filter id="shadow" x="-20%" y="-20%" width="140%" height="150%"><feGaussianBlur in="SourceAlpha" stdDeviation="14"/><feOffset dy="10"/><feComponentTransfer><feFuncA type="linear" slope="0.35"/></feComponentTransfer><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>` +
    `<g filter="url(#shadow)"><rect x="40" y="30" width="560" height="340" rx="10" fill="#ffffff"/>` +
    `<path d="M40,58 v-18 a10,10 0 0 1 10,-10 h540 a10,10 0 0 1 10,10 v18 z" fill="#e8eaed"/>` +
    `<circle cx="60" cy="44" r="6" fill="#ff5f57"/><circle cx="80" cy="44" r="6" fill="#febc2e"/><circle cx="100" cy="44" r="6" fill="#28c840"/>` +
    text(320, 49, 'notes.txt', { size: 13, fill: '#3c4043', anchor: 'middle' }) +
    text(64, 96, 'Shopping list', { size: 20, weight: 700, fill: '#202124' }) +
    [
      'Two lemons and a bunch of mint',
      'Oat milk',
      'Batteries for the smoke alarm',
      'A birthday card for Sam',
    ]
      .map(
        (s, i) =>
          `<rect x="64" y="${118 + i * 34}" width="14" height="14" rx="3" fill="none" stroke="#5f6368" stroke-width="1.5"/>` +
          text(90, 131 + i * 34, s, { size: 15, fill: '#202124' }),
      )
      .join('') +
    `<rect x="64" y="290" width="512" height="1" fill="#dadce0"/>` +
    text(64, 320, '4 items, edited just now', { size: 12, fill: '#5f6368' }) +
    `</g>`
  );
}

// --- round 6: color scales -----------------------------------------------------
// Heatmaps whose tones must come out in order (SPEC 4.3, "Order guard"), and
// images that look a little like them and are no scales. Where every cell
// lies, and which step of the scale it shows, is written to
// fixtures/scales.json for test/order.test.ts.

const SCALES = {
  blues: [
    '#f7fbff',
    '#deebf7',
    '#c6dbef',
    '#9ecae1',
    '#6baed6',
    '#4292c6',
    '#2171b5',
    '#08519c',
    '#08306b',
  ],
  greens: [
    '#f7fcf5',
    '#e5f5e0',
    '#c7e9c0',
    '#a1d99b',
    '#74c476',
    '#41ab5d',
    '#238b45',
    '#006d2c',
    '#00441b',
  ],
  ylorrd: [
    '#ffffcc',
    '#ffeda0',
    '#fed976',
    '#feb24c',
    '#fd8d3c',
    '#fc4e2a',
    '#e31a1c',
    '#bd0026',
    '#800026',
  ],
  ylgnbu: [
    '#ffffd9',
    '#edf8b1',
    '#c7e9b4',
    '#7fcdbb',
    '#41b6c4',
    '#1d91c0',
    '#225ea8',
    '#253494',
    '#081d58',
  ],
  viridis: [
    '#440154',
    '#482878',
    '#3e4989',
    '#31688e',
    '#26828e',
    '#1f9e89',
    '#35b779',
    '#6ece58',
    '#b5de2b',
    '#fde725',
  ],
  reds: [
    '#fff5f0',
    '#fee0d2',
    '#fcbba1',
    '#fc9272',
    '#fb6a4a',
    '#ef3b2c',
    '#cb181d',
    '#a50f15',
    '#67000d',
  ],
  contributions: ['#ebedf0', '#9be9a8', '#40c463', '#30a14e', '#216e39'],
};

/** Geometry of the scale fixtures, by file name: sample points per step, low to high. */
const scaleGeometry = {};

/**
 * A grid of flat cells. `step(col, row)` picks the step of the scale a cell
 * shows. Returns the markup and, per step, a point well inside every cell of
 * that step (its upper left part, clear of a number printed in the middle).
 */
function heatmapGrid({ x, y, cols, rows, cell, gap, scale, step, rx = 0, annotate = false }) {
  let body = '';
  const points = scale.map(() => []);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const k = step(col, row);
      const cx = x + col * (cell + gap);
      const cy = y + row * (cell + gap);
      body += `<rect x="${cx}" y="${cy}" width="${cell}" height="${cell}"${rx ? ` rx="${rx}"` : ''} fill="${scale[k]}"/>`;
      if (annotate)
        body += text(
          cx + cell / 2,
          cy + cell / 2 + 5,
          String(k * 12 + ((col * 7 + row * 3) % 10)),
          {
            size: 12,
            anchor: 'middle',
            fill: k >= scale.length / 2 ? '#ffffff' : '#24292f',
          },
        );
      const inset = Math.max(3, Math.round(cell / 5));
      points[k].push([cx + inset, cy + inset]);
    }
  }
  return { body, points };
}

/** Deterministic cell values: a smooth field, so that neighbors are near in value. */
const smoothSteps = (seed, n, scale = 0.35) => {
  const noise = valueNoise(seed);
  return (col, row) =>
    Math.max(
      0,
      Math.min(n - 1, Math.floor(fbm(noise, col * scale, row * scale, 3) * 1.6 * n - 0.3 * n)),
    );
};
/** Deterministic cell values with no order at all. */
const randomSteps = (seed, n, cols) => {
  const rand = mulberry32(seed);
  const values = Array.from({ length: 4096 }, () => Math.floor(rand() * n));
  return (col, row) => values[row * cols + col];
};
/** Every step in turn, along the diagonals. */
const diagonalSteps = (n) => (col, row) => (col + row) % n;

/** A labeled heatmap with white gaps between the cells: the classic seaborn look. */
function heatmapGapped(name, scale, { gap, steps, annotate = false, title }) {
  const cols = 9;
  const rows = 6;
  const cell = 44;
  const grid = heatmapGrid({ x: 90, y: 60, cols, rows, cell, gap, scale, step: steps, annotate });
  scaleGeometry[name] = { steps: grid.points };
  let labels = '';
  for (let col = 0; col < cols; col++)
    labels += text(
      90 + col * (cell + gap) + cell / 2,
      60 + rows * (cell + gap) + 18,
      `w${col + 1}`,
      {
        size: 12,
        anchor: 'middle',
        fill: '#57606a',
      },
    );
  ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].forEach((day, row) => {
    labels += text(80, 60 + row * (cell + gap) + cell / 2 + 4, day, {
      size: 12,
      anchor: 'end',
      fill: '#57606a',
    });
  });
  return (
    `<rect width="560" height="400" fill="#ffffff"/>` +
    text(90, 38, title, { size: 18, weight: 700 }) +
    grid.body +
    labels
  );
}

/** Cells that touch, as imshow and pcolormesh draw them. */
function heatmapFlush(name, scale, { steps, title }) {
  const cols = 12;
  const rows = 7;
  const cell = 36;
  const grid = heatmapGrid({ x: 70, y: 60, cols, rows, cell, gap: 0, scale, step: steps });
  scaleGeometry[name] = { steps: grid.points };
  let axes = `<rect x="70" y="60" width="${cols * cell}" height="${rows * cell}" fill="none" stroke="#24292f" stroke-width="1"/>`;
  for (let col = 0; col <= cols; col += 3)
    axes += text(70 + col * cell, 60 + rows * cell + 18, String(col * 5), {
      size: 12,
      anchor: 'middle',
      fill: '#57606a',
    });
  for (let row = 0; row <= rows; row += 2)
    axes += text(62, 64 + row * cell, String(row * 10), {
      size: 12,
      anchor: 'end',
      fill: '#57606a',
    });
  return (
    `<rect width="560" height="360" fill="#ffffff"/>` +
    text(70, 38, title, { size: 18, weight: 700 }) +
    grid.body +
    axes
  );
}

/** A contribution calendar: small rounded cells, a gray step for "none", a legend row. */
function contributionCalendar(name) {
  const scale = SCALES.contributions;
  const rand = mulberry32(91);
  const values = Array.from({ length: 4096 }, () => {
    const v = rand();
    return v < 0.3 ? 0 : v < 0.55 ? 1 : v < 0.75 ? 2 : v < 0.9 ? 3 : 4;
  });
  const cols = 36;
  const grid = heatmapGrid({
    x: 44,
    y: 44,
    cols,
    rows: 7,
    cell: 11,
    gap: 3,
    scale,
    rx: 2,
    step: (col, row) => values[row * cols + col],
  });
  const legend = heatmapGrid({
    x: 440,
    y: 158,
    cols: 5,
    rows: 1,
    cell: 11,
    gap: 3,
    scale,
    rx: 2,
    step: (col) => col,
  });
  scaleGeometry[name] = { steps: grid.points.map((list, k) => [...list, ...legend.points[k]]) };
  let labels = '';
  ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug'].forEach((month, k) => {
    labels += text(44 + k * 63, 34, month, { size: 11, fill: '#57606a' });
  });
  ['Mon', 'Wed', 'Fri'].forEach((day, k) => {
    labels += text(36, 68 + k * 28, day, { size: 10, anchor: 'end', fill: '#57606a' });
  });
  return (
    `<rect width="580" height="190" fill="#ffffff"/>` +
    grid.body +
    legend.body +
    labels +
    text(432, 168, 'Less', { size: 11, anchor: 'end', fill: '#57606a' }) +
    text(516, 168, 'More', { size: 11, fill: '#57606a' }) +
    text(44, 168, '412 contributions in the last 8 months', { size: 12, fill: '#24292f' })
  );
}

/** A heatmap with gaps and a continuous color bar next to it, with ticks. */
function heatmapWithLegend(name) {
  const scale = SCALES.reds;
  const cols = 8;
  const rows = 6;
  const cell = 44;
  const gap = 2;
  const grid = heatmapGrid({
    x: 80,
    y: 60,
    cols,
    rows,
    cell,
    gap,
    scale,
    step: smoothSteps(23, scale.length, 0.45),
  });
  const top = 60;
  const height = rows * (cell + gap) - gap;
  const stops = scale
    .map((color, k) => `<stop offset="${k / (scale.length - 1)}" stop-color="${color}"/>`)
    .join('');
  // The bar runs from the lowest step at the bottom to the highest at the top.
  let bar =
    `<defs><linearGradient id="bar" x1="0" y1="1" x2="0" y2="0">${stops}</linearGradient></defs>` +
    `<rect x="480" y="${top}" width="22" height="${height}" fill="url(#bar)"/>` +
    `<rect x="480" y="${top}" width="22" height="${height}" fill="none" stroke="#24292f" stroke-width="1"/>`;
  for (let k = 0; k <= 4; k++) {
    const ty = top + (height * k) / 4;
    bar +=
      `<path d="M502,${ty} h5" stroke="#24292f" stroke-width="1"/>` +
      text(512, ty + 4, (1 - k / 4).toFixed(2), { size: 12, fill: '#24292f' });
  }
  const legend = [];
  for (let k = 0; k < 24; k++)
    legend.push([491, Math.round(top + height - 6 - ((height - 12) * k) / 23)]);
  scaleGeometry[name] = { steps: grid.points, legend };
  return (
    `<rect width="580" height="380" fill="#ffffff"/>` +
    text(80, 38, 'Error rate by region and hour', { size: 18, weight: 700 }) +
    grid.body +
    bar
  );
}

/** Not a scale: bars in six series colors, with a legend. */
function categoricalChart() {
  const colors = ['#4e79a7', '#f28e2b', '#e15759', '#76b7b2', '#59a14f', '#b07aa1'];
  const names = ['api', 'web', 'jobs', 'cache', 'search', 'mail'];
  const rand = mulberry32(5);
  let body =
    `<rect width="640" height="400" fill="#ffffff"/>` +
    text(60, 36, 'Requests by service', { size: 18, weight: 700 });
  for (let i = 0; i <= 4; i++) {
    const y = 330 - i * 60;
    body += `<line x1="60" y1="${y}" x2="610" y2="${y}" stroke="#e5e7eb" stroke-width="1"/>`;
    body += text(52, y + 4, String(i * 25), { size: 12, fill: '#57606a', anchor: 'end' });
  }
  for (let group = 0; group < 4; group++) {
    colors.forEach((color, k) => {
      const h = Math.round(40 + rand() * 190);
      body += `<rect x="${76 + group * 136 + k * 20}" y="${330 - h}" width="20" height="${h}" fill="${color}"/>`;
    });
    body += text(76 + group * 136 + 60, 350, `Q${group + 1}`, {
      size: 12,
      fill: '#57606a',
      anchor: 'middle',
    });
  }
  body += `<line x1="60" y1="330" x2="610" y2="330" stroke="#24292f" stroke-width="1.5"/>`;
  names.forEach((name, k) => {
    body +=
      `<rect x="${60 + k * 92}" y="368" width="14" height="14" fill="${colors[k]}"/>` +
      text(80 + k * 92, 380, name, { size: 13, fill: '#24292f' });
  });
  return body;
}

/** Not a scale: a diagram of pastel boxes, some touching, in unrelated colors. */
function pastelDiagram() {
  const box = (x, y, w, h, fill, stroke, label) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="2"/>` +
    text(x + w / 2, y + h / 2 + 5, label, { anchor: 'middle', size: 15, fill: '#24292f' });
  return (
    `<rect width="640" height="380" fill="#ffffff"/>` +
    `<rect x="24" y="24" width="592" height="150" rx="12" fill="#f6f8fa" stroke="#d0d7de" stroke-width="1.5"/>` +
    text(40, 48, 'Ingest', { size: 13, weight: 700, fill: '#57606a' }) +
    box(40, 70, 130, 80, '#f8cecc', '#b85450', 'Sources') +
    box(180, 70, 130, 80, '#dae8fc', '#6c8ebf', 'Queue') +
    box(320, 70, 130, 80, '#d5e8d4', '#82b366', 'Workers') +
    box(460, 70, 130, 80, '#fff2cc', '#d6b656', 'Store') +
    `<rect x="24" y="200" width="592" height="150" rx="12" fill="#f6f8fa" stroke="#d0d7de" stroke-width="1.5"/>` +
    text(40, 224, 'Serve', { size: 13, weight: 700, fill: '#57606a' }) +
    box(40, 246, 180, 80, '#e1d5e7', '#9673a6', 'Index') +
    box(230, 246, 180, 80, '#ffe6cc', '#d79b00', 'API') +
    box(420, 246, 170, 80, '#dae8fc', '#6c8ebf', 'Clients') +
    `<path d="M105,150 v60 M245,150 v60 M385,150 v60 M525,150 v60" stroke="#57606a" stroke-width="2" fill="none"/>`
  );
}

/**
 * Not a scale: a mark filled with a gradient, next to a dark wordmark, on a
 * transparent canvas. The mark (16..96 x 14..94) is kept whole.
 */
function gradientMark() {
  return (
    `<defs><linearGradient id="mark" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c3aed"/><stop offset="0.5" stop-color="#ec4899"/><stop offset="1" stop-color="#fb923c"/></linearGradient></defs>` +
    `<rect x="16" y="14" width="80" height="80" rx="20" fill="url(#mark)"/>` +
    `<path d="M40,66 l16,-28 l16,28 z" fill="#ffffff"/>` +
    `<text x="116" y="74" font-family="${FONT}" font-size="54" font-weight="700" fill="#1b1f23">prism</text>`
  );
}

// --- tiny hand-rolled encoders for formats sharp cannot write ----------------

// --- round 2A: kept regions ---------------------------------------------------
// Geometry used by test/fixtures-kept.test.ts: keep the two in step.

/** Colored boxes with black text on a transparent canvas, joined by black connectors. */
// --- round 6: drop shadows on paper ------------------------------------------
// Boxes with soft drop shadows on white paper, as diagram tools export them
// (the kind of the system-design-primer diagrams). test/raster.test.ts checks
// the places of the shadows; its rectangles follow this geometry.
function shadowDiagram() {
  const label = (x, y, s) => text(x, y, s, { size: 17, fill: '#111', anchor: 'middle' });
  return (
    `<defs>` +
    `<filter id="drop" x="-30%" y="-30%" width="160%" height="180%"><feGaussianBlur in="SourceAlpha" stdDeviation="5"/><feOffset dx="2" dy="5"/><feComponentTransfer><feFuncA type="linear" slope="0.55"/></feComponentTransfer><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>` +
    `<linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4f4f4"/><stop offset="1" stop-color="#9a9a9a"/></linearGradient>` +
    `<marker id="tip" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#111"/></marker>` +
    `</defs>` +
    `<rect width="640" height="380" fill="#ffffff"/>` +
    `<g filter="url(#drop)" stroke="#222" stroke-width="2">` +
    `<rect x="50" y="60" width="130" height="70" rx="18" fill="#ffffff"/>` +
    `<rect x="50" y="230" width="130" height="70" rx="18" fill="#ffffff"/>` +
    `<rect x="400" y="50" width="130" height="80" fill="url(#shade)"/>` +
    `<ellipse cx="465" cy="265" rx="80" ry="45" fill="#ffffff"/>` +
    `</g>` +
    `<g stroke="#111" stroke-width="2" fill="none" marker-end="url(#tip)">` +
    `<path d="M184,95 H396"/><path d="M184,265 H381"/><path d="M465,134 V216"/>` +
    `</g>` +
    label(115, 101, 'Client') +
    label(115, 271, 'Client') +
    label(465, 96, 'Primary') +
    label(465, 271, 'Replica') +
    text(290, 84, 'writes', { size: 14, fill: '#111', anchor: 'middle' }) +
    text(282, 254, 'reads', { size: 14, fill: '#111', anchor: 'middle' }) +
    text(476, 180, 'replication', { size: 14, fill: '#111' })
  );
}

/** The image with the faint gray noise of a re-saved export on every pixel. */
async function withPaperNoise(png, seed) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const rand = mulberry32(seed);
  for (let p = 0; p < data.length; p += 4) {
    const d = Math.floor(rand() * 3);
    if (data[p] < 8 || data[p + 1] < 8 || data[p + 2] < 8) continue;
    data[p] -= d;
    data[p + 1] -= d;
    data[p + 2] -= d;
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
    .png()
    .toBuffer();
}

function boxesOnCanvas() {
  const box = (x, y, fill, label) =>
    `<rect x="${x}" y="${y}" width="150" height="64" rx="6" fill="${fill}"/>` +
    text(x + 75, y + 38, label, { size: 16, anchor: 'middle' });
  const line = (x1, y1, x2, y2) =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#000" stroke-width="2"/>`;
  return (
    text(40, 40, 'Request path', { size: 20, weight: 700 }) +
    box(40, 70, '#ffd54f', 'Client') +
    box(250, 70, '#4fc3f7', 'Gateway') +
    box(460, 70, '#81c784', 'Service') +
    box(250, 220, '#ff8a65', 'Cache') +
    box(460, 220, '#ba68c8', 'Database') +
    line(190, 102, 250, 102) +
    line(400, 102, 460, 102) +
    line(325, 134, 325, 220) +
    line(535, 134, 535, 220) +
    text(210, 96, 'TLS', { size: 12 }) +
    text(335, 180, 'read-through', { size: 12 }) +
    text(40, 330, 'Arrows show the direction of the first request.', { size: 13 })
  );
}

/** A vivid mark with white faces next to a dark wordmark, on a transparent canvas. */
function markWithWordmark() {
  return (
    `<rect x="16" y="14" width="80" height="80" rx="16" fill="#2f81f7"/>` +
    `<rect x="34" y="32" width="18" height="44" fill="#ffffff"/>` +
    `<rect x="60" y="32" width="18" height="44" fill="#ffffff"/>` +
    `<text x="116" y="74" font-family="${FONT}" font-size="54" font-weight="700" fill="#1b1f23">acme</text>`
  );
}

/** White paper, a photo thumbnail and a caption. */
function photoFigure(photoHref) {
  return (
    `<rect width="560" height="360" fill="#ffffff"/>` +
    text(40, 44, 'Figure 2: field test', { size: 20, weight: 700 }) +
    `<image x="40" y="64" width="300" height="206" preserveAspectRatio="none" xlink:href="${photoHref}"/>` +
    text(40, 296, 'The test site at dawn, looking east.', { size: 14 }) +
    text(40, 318, 'Photo taken before the sensors were installed.', { size: 12, fill: '#57606a' }) +
    text(360, 90, 'Altitude: 1840 m', { size: 13 }) +
    text(360, 112, 'Wind: 12 km/h', { size: 13 }) +
    text(360, 134, 'Visibility: clear', { size: 13 })
  );
}

/** A flowchart with a piece of shaded clip art (a monitor) in it. */
function clipartDiagram() {
  const box = (x, y, label) =>
    `<rect x="${x}" y="${y}" width="130" height="50" rx="8" fill="#ffffff" stroke="#000" stroke-width="2"/>` +
    text(x + 65, y + 31, label, { size: 15, anchor: 'middle' });
  return (
    `<defs>` +
    `<linearGradient id="case" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8fa3c8"/><stop offset="1" stop-color="#2c3e66"/></linearGradient>` +
    `<linearGradient id="screen" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#9fd4a8"/><stop offset="1" stop-color="#1f6f4a"/></linearGradient>` +
    `<linearGradient id="foot" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c9a66b"/><stop offset="1" stop-color="#7a5a2a"/></linearGradient>` +
    `</defs>` +
    `<rect width="640" height="360" fill="#ffffff"/>` +
    text(40, 44, 'Where the request goes', { size: 20, weight: 700 }) +
    // the clip art: 40..200 x 90..250
    `<rect x="40" y="90" width="160" height="116" rx="8" fill="url(#case)"/>` +
    `<rect x="54" y="104" width="132" height="88" fill="url(#screen)"/>` +
    `<rect x="100" y="206" width="40" height="24" fill="url(#foot)"/>` +
    `<rect x="70" y="230" width="100" height="20" rx="4" fill="url(#foot)"/>` +
    text(120, 280, 'your laptop', { size: 13, anchor: 'middle' }) +
    box(280, 123, 'Load balancer') +
    box(470, 123, 'App server') +
    `<line x1="200" y1="148" x2="280" y2="148" stroke="#000" stroke-width="2"/>` +
    `<line x1="410" y1="148" x2="470" y2="148" stroke="#000" stroke-width="2"/>` +
    text(240, 140, 'HTTPS', { size: 12, anchor: 'middle' })
  );
}

/**
 * A figure in the style of a paper: boxes and labels on white, fed by a grid
 * of small pale photo patches. Most patches are as light as the paper, so
 * only their texture tells them from it; two have darker content.
 * Patches: 56x56 at x = 40 + 64*col, y = 96 + 64*row (3x3).
 */
function palePatchFigure(patches) {
  const box = (x, y, w, label) =>
    `<rect x="${x}" y="${y}" width="${w}" height="44" rx="8" fill="#ffffff" stroke="#000" stroke-width="2"/>` +
    text(x + w / 2, y + 28, label, { size: 15, anchor: 'middle' });
  let grid = '';
  for (let k = 0; k < 9; k++) {
    const x = 40 + 64 * (k % 3);
    const y = 96 + 64 * Math.floor(k / 3);
    grid += `<image x="${x}" y="${y}" width="56" height="56" xlink:href="${patches[k]}"/>`;
  }
  return (
    `<rect width="640" height="360" fill="#ffffff"/>` +
    text(40, 44, 'Patches go through a shared layer', { size: 20, weight: 700 }) +
    text(40, 68, 'Each patch is embedded on its own.', { size: 13, fill: '#57606a' }) +
    grid +
    `<path d="M232,188 h48" stroke="#000" stroke-width="2" fill="none"/>` +
    box(280, 166, 150, 'Patch embedding') +
    `<path d="M430,188 h40" stroke="#000" stroke-width="2" fill="none"/>` +
    box(470, 166, 130, 'Mixer layers') +
    text(355, 240, 'one vector per patch', { size: 12, anchor: 'middle', fill: '#57606a' })
  );
}

/**
 * A filled contour plot on a sequential scale from near white to deep blue,
 * with its legend: the tones must keep their order in the dark variant.
 * Legend: x 520..544, 13 bands of 20 px from y = 60 (deepest) to y = 320.
 * Plot: 60..460 x 60..320, concentric bands around (260, 190).
 */
const SEQUENTIAL_SCALE = [
  '#f7fbff',
  '#e3eef9',
  '#d0e1f2',
  '#b7d4ea',
  '#94c4df',
  '#6baed6',
  '#4a98c9',
  '#2e7ebc',
  '#1764ab',
  '#084a91',
  '#083674',
  '#08306b',
  '#06255a',
];
function contourPlot() {
  const n = SEQUENTIAL_SCALE.length;
  let plot = `<clipPath id="frame"><rect x="60" y="60" width="400" height="260"/></clipPath><g clip-path="url(#frame)">`;
  for (let k = 0; k < n; k++) {
    const t = 1 - k / n;
    plot += `<ellipse cx="260" cy="190" rx="${Math.round(290 * t)}" ry="${Math.round(200 * t)}" fill="${SEQUENTIAL_SCALE[k]}" stroke="#5b7fb5" stroke-opacity="0.45" stroke-width="1"/>`;
  }
  plot += `</g><rect x="60" y="60" width="400" height="260" fill="none" stroke="#000" stroke-width="1"/>`;
  let legend = '';
  for (let k = 0; k < n; k++)
    legend += `<rect x="520" y="${60 + 20 * (n - 1 - k)}" width="24" height="20" fill="${SEQUENTIAL_SCALE[k]}"/>`;
  legend += `<rect x="520" y="60" width="24" height="260" fill="none" stroke="#000" stroke-width="1"/>`;
  for (let k = 0; k <= 4; k++)
    legend +=
      `<path d="M544,${60 + 65 * k} h5" stroke="#000" stroke-width="1"/>` +
      text(554, 65 + 65 * k, String(20 - 15 * k), { size: 13 });
  let axes = '';
  for (let k = 0; k <= 4; k++)
    axes +=
      text(60 + 100 * k, 340, String(-512 + 256 * k), { size: 12, anchor: 'middle' }) +
      text(52, 64 + 65 * k, String(512 - 256 * k), { size: 12, anchor: 'end' });
  return (
    `<rect width="640" height="360" fill="#ffffff"/>` +
    text(60, 40, 'Average spectrum (dB)', { size: 18, weight: 700 }) +
    plot +
    legend +
    axes
  );
}

/**
 * Holes in vivid shapes, on white paper. Two ring marks drawn with white dots
 * (centers (60, 80) and (170, 80)): their white middle is drawn too and is
 * kept. Everything else is the page showing through: the counters of bold
 * colored letters, the middle of a donut chart (center (120, 250), radii 44
 * and 80), of a progress ring (center (300, 250), radius 62, stroke 16) and
 * of a box with a thick colored outline (400..600 x 190..310, stroke 10).
 */
function shapesWithHoles() {
  const ring = (cx, cy, r, hole, dot) =>
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#fb8500"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${hole}" fill="#ffffff"/>` +
    [0, 60, 120, 180, 240, 300]
      .map((a) => {
        const t = (a * Math.PI) / 180;
        const d = (r + hole) / 2;
        return `<circle cx="${cx + d * Math.cos(t)}" cy="${cy + d * Math.sin(t)}" r="${dot}" fill="#ffffff"/>`;
      })
      .join('');
  const arc = (cx, cy, r0, r1, from, to, fill) => {
    const at = (r, a) =>
      `${(cx + r * Math.cos((a * Math.PI) / 180)).toFixed(2)},${(cy + r * Math.sin((a * Math.PI) / 180)).toFixed(2)}`;
    const large = to - from > 180 ? 1 : 0;
    return `<path d="M${at(r1, from)} A${r1},${r1} 0 ${large} 1 ${at(r1, to)} L${at(r0, to)} A${r0},${r0} 0 ${large} 0 ${at(r0, from)} Z" fill="${fill}"/>`;
  };
  return (
    `<rect width="640" height="360" fill="#ffffff"/>` +
    ring(60, 80, 22, 9, 2.6) +
    ring(170, 80, 44, 18, 5) +
    text(250, 112, 'BOOKS', { size: 92, weight: 700, fill: '#e8590c' }) +
    arc(120, 250, 44, 80, -90, 60, '#fb8500') +
    arc(120, 250, 44, 80, 60, 170, '#2da44e') +
    arc(120, 250, 44, 80, 170, 270, '#54aeff') +
    `<circle cx="300" cy="250" r="62" fill="none" stroke="#54aeff" stroke-width="16"/>` +
    `<rect x="405" y="195" width="190" height="110" fill="none" stroke="#8250df" stroke-width="10"/>` +
    text(500, 256, 'outlined', { size: 18, anchor: 'middle' })
  );
}

/** The flowchart inside a thin colored frame: the frame must not freeze it. */
function framedDiagram() {
  return (
    flowchart() +
    `<rect x="6" y="6" width="628" height="388" rx="10" fill="none" stroke="#ff7a00" stroke-width="3"/>`
  );
}

/** Dark vivid boxes with white text on white paper. */
function darkBoxes() {
  const box = (x, fill, label) =>
    `<rect x="${x}" y="110" width="160" height="80" rx="8" fill="${fill}"/>` +
    text(x + 80, 157, label, { size: 18, weight: 700, fill: '#ffffff', anchor: 'middle' });
  return (
    `<rect width="640" height="300" fill="#ffffff"/>` +
    text(40, 56, 'Three services', { size: 22, weight: 700 }) +
    box(40, '#1e3a8a', 'Billing') +
    box(240, '#7f1d1d', 'Alerts') +
    box(440, '#14532d', 'Search') +
    text(40, 240, 'White labels on dark boxes must stay readable.', { size: 13, fill: '#57606a' })
  );
}

/** Pure blue thin lines and text on white. */
function blueLines() {
  let body = `<rect width="640" height="300" fill="#ffffff"/>`;
  body += text(40, 50, 'Pure blue on white', { size: 22, weight: 700, fill: '#0000ff' });
  body += `<polyline points="40,240 120,180 200,210 280,120 360,150 440,90 520,130 600,70" fill="none" stroke="#0000ff" stroke-width="1.5"/>`;
  for (let i = 0; i < 5; i++)
    body += `<line x1="40" y1="${90 + i * 40}" x2="600" y2="${90 + i * 40}" stroke="#0000ff" stroke-width="1"/>`;
  body += text(40, 280, 'Every line and every word here is #0000ff.', {
    size: 14,
    fill: '#0000ff',
  });
  return body;
}

/** A light UI screenshot whose photo lies flush against the right and bottom edges. */
function screenshotPhotoAtEdge(photoHref) {
  return (
    `<rect width="640" height="400" fill="#ffffff"/>` +
    `<rect width="640" height="44" fill="#f6f8fa"/><line x1="0" y1="44" x2="640" y2="44" stroke="#d0d7de"/>` +
    text(20, 28, 'Gallery / 2024 / launch', { size: 14, weight: 600, fill: '#24292f' }) +
    text(20, 80, 'Launch day', { size: 18, weight: 700, fill: '#24292f' }) +
    text(20, 104, 'Scroll to see the rest.', { size: 12, fill: '#57606a' }) +
    `<image x="340" y="200" width="300" height="200" preserveAspectRatio="none" xlink:href="${photoHref}"/>`
  );
}

function crc32(buf) {
  let c;
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** Two-frame APNG from two RGB frames of equal size. */
function apng(w, h, frames) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const actl = Buffer.alloc(8);
  actl.writeUInt32BE(frames.length, 0);
  const scanlines = (rgb) => {
    const out = Buffer.alloc((w * 3 + 1) * h);
    for (let y = 0; y < h; y++) rgb.copy(out, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
    return deflateSync(out);
  };
  const chunks = [
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('acTL', actl),
  ];
  let seq = 0;
  frames.forEach((rgb, i) => {
    const fctl = Buffer.alloc(26);
    fctl.writeUInt32BE(seq++, 0);
    fctl.writeUInt32BE(w, 4);
    fctl.writeUInt32BE(h, 8);
    fctl.writeUInt16BE(1, 20);
    fctl.writeUInt16BE(2, 22);
    chunks.push(pngChunk('fcTL', fctl));
    if (i === 0) chunks.push(pngChunk('IDAT', scanlines(rgb)));
    else {
      const s = Buffer.alloc(4);
      s.writeUInt32BE(seq++, 0);
      chunks.push(pngChunk('fdAT', Buffer.concat([s, scanlines(rgb)])));
    }
  });
  chunks.push(pngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

// --- main ---------------------------------------------------------------------

// --- round 11: panels on a transparent canvas ----------------------------------
// Transparency does not by itself mean that the content stands on the page: a
// window capture with a shadow margin or a card with padding is an opaque
// panel that brings its own background. The dark ones must be left alone.

const WINDOW_SHADOW = `<defs><filter id="shadow" x="-20%" y="-20%" width="140%" height="150%"><feGaussianBlur in="SourceAlpha" stdDeviation="14"/><feOffset dy="10"/><feComponentTransfer><feFuncA type="linear" slope="0.35"/></feComponentTransfer><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>`;

/** Lines of a terminal session in the colors of a dark theme. */
function terminalLines(x, y, lines) {
  return lines
    .map((line, i) =>
      line.map(([dx, s, fill]) => text(x + dx, y + i * 22, s, { size: 14, fill })).join(''),
    )
    .join('');
}

const SESSION = [
  [[0, '$ zcat access.log.gz | topk --by status', '#abb2bf']],
  [[0, '== [ BASIC ] ==============================', '#5c6370']],
  [
    [0, 'STATUS:', '#abb2bf'],
    [80, '200', '#98c379'],
    [130, 'COUNT:', '#abb2bf'],
    [200, '48211', '#d19a66'],
  ],
  [
    [0, 'STATUS:', '#abb2bf'],
    [80, '304', '#61afef'],
    [130, 'COUNT:', '#abb2bf'],
    [200, '9034', '#d19a66'],
  ],
  [
    [0, 'STATUS:', '#abb2bf'],
    [80, '404', '#e06c75'],
    [130, 'COUNT:', '#abb2bf'],
    [200, '377', '#d19a66'],
  ],
  [[0, '== [ TIMING ] =============================', '#5c6370']],
  [
    [0, 'P50:', '#abb2bf'],
    [80, '12 ms', '#c678dd'],
    [160, 'P99:', '#abb2bf'],
    [240, '310 ms', '#c678dd'],
  ],
  [[0, 'done in 0.42 s', '#98c379']],
  [[0, '$ _', '#abb2bf']],
];

/**
 * A dark terminal window on a transparent canvas, as window captures look:
 * a soft shadow margin all around and a light title bar. With `pane`, a
 * light preview pane takes the right third of the window.
 */
function darkWindowWithShadow({ pane = false } = {}) {
  return (
    WINDOW_SHADOW +
    `<g filter="url(#shadow)"><rect x="40" y="30" width="560" height="340" rx="10" fill="#282c34"/>` +
    `<path d="M40,58 v-18 a10,10 0 0 1 10,-10 h540 a10,10 0 0 1 10,10 v18 z" fill="#e8eaed"/>` +
    `<circle cx="60" cy="44" r="6" fill="#ff5f57"/><circle cx="80" cy="44" r="6" fill="#febc2e"/><circle cx="100" cy="44" r="6" fill="#28c840"/>` +
    text(320, 49, 'Terminal', { size: 13, fill: '#3c4043', anchor: 'middle' }) +
    terminalLines(60, 92, SESSION) +
    (pane
      ? `<path d="M410,58 h190 v302 a10,10 0 0 1 -10,10 h-180 z" fill="#f6f8fa"/>` +
        text(426, 92, 'Preview', { size: 16, weight: 700, fill: '#1f2328' }) +
        [
          'Status codes by count',
          'for the last hour.',
          '',
          '200 is the usual answer;',
          '404 wants a look.',
        ]
          .map((s, i) => text(426, 122 + i * 22, s, { size: 13, fill: '#1f2328' }))
          .join('')
      : '') +
    `</g>`
  );
}

/** A dark window that fills the image: only its rounded corners are transparent. */
function darkWindowRounded() {
  return (
    `<rect width="560" height="340" rx="14" fill="#1e1e2e"/>` +
    `<path d="M0,30 v-16 a14,14 0 0 1 14,-14 h532 a14,14 0 0 1 14,14 v16 z" fill="#181825"/>` +
    `<circle cx="22" cy="15" r="6" fill="#f38ba8"/><circle cx="42" cy="15" r="6" fill="#f9e2af"/><circle cx="62" cy="15" r="6" fill="#a6e3a1"/>` +
    text(280, 20, 'zsh', { size: 13, fill: '#a6adc8', anchor: 'middle' }) +
    terminalLines(22, 64, SESSION)
  );
}

/** A dark card with a transparent margin on every side. */
function darkCardWithPadding() {
  return (
    `<rect x="70" y="50" width="500" height="240" rx="16" fill="#161b22"/>` +
    text(100, 100, 'Release 2.4', { size: 26, weight: 700, fill: '#f0f6fc' }) +
    text(100, 132, 'Faster cold starts, and a quieter log.', { size: 15, fill: '#c9d1d9' }) +
    [
      'Startup is 38% faster on large workspaces',
      'Warnings are grouped by source',
      'The cache survives a crash',
    ]
      .map(
        (s, i) =>
          `<circle cx="106" cy="${167 + i * 30}" r="3" fill="#8b949e"/>` +
          text(120, 172 + i * 30, s, { size: 14, fill: '#c9d1d9' }),
      )
      .join('') +
    text(100, 266, 'Read the notes', { size: 13, fill: '#58a6ff' })
  );
}

/**
 * Content standing on the canvas (a dark wordmark and a tagline) next to a
 * small dark badge with light text: there is a filled dark face, but it is a
 * detail. The wordmark vanishes on a dark page, so the image is converted.
 */
function wordmarkWithBadge() {
  return (
    text(20, 62, 'lanternfish', { size: 46, weight: 800, fill: '#1b1f23' }) +
    text(22, 92, 'a tiny static site server', { size: 16, fill: '#1b1f23' }) +
    `<rect x="318" y="26" width="70" height="26" rx="13" fill="#24292f"/>` +
    text(353, 44, 'v2.0', { size: 14, weight: 700, fill: '#ffffff', anchor: 'middle' })
  );
}

/**
 * The boundary: a dark panel over about half of the image, which reads on a
 * dark page, next to dark text on the canvas, which does not. A conversion
 * would fix one half and turn the other into a light box.
 */
function halfPanelHalfText() {
  return (
    `<rect x="20" y="20" width="300" height="260" rx="10" fill="#1e1e2e"/>` +
    terminalLines(
      36,
      54,
      // Cut to the width of the panel.
      SESSION.slice(0, 8).map((line) =>
        line.filter(([dx]) => dx < 210).map(([dx, s, fill]) => [dx, s.slice(0, 30), fill]),
      ),
    ) +
    text(350, 60, 'What it prints', { size: 24, weight: 700, fill: '#1f2328' }) +
    [
      'Every status code of the log,',
      'with how often it was seen,',
      'the most common one first.',
      '',
      'Timings come last: the median',
      'and the slowest percentile.',
    ]
      .map((s, i) => text(350, 96 + i * 26, s, { size: 16, fill: '#1f2328' }))
      .join('')
  );
}

/**
 * Black content on a mid-gray plate, on a transparent canvas: the plate keeps
 * the contrast of everything on it, on any page. Nothing to convert.
 */
function markOnGrayPlate() {
  return (
    `<rect x="30" y="20" width="240" height="240" rx="28" fill="#b3b3b3"/>` +
    `<circle cx="150" cy="118" r="62" fill="#000000"/>` +
    `<path d="M150,78 l34,58 h-68 z" fill="#b3b3b3"/>` +
    text(150, 222, 'TRIANGLE', { size: 30, weight: 800, fill: '#000000', anchor: 'middle' }) +
    text(150, 246, 'ENGINE', { size: 16, weight: 700, fill: '#000000', anchor: 'middle' })
  );
}

// --- round 15: ink on a transparent canvas ------------------------------------
// Ink that stands on the canvas takes a tone that reads on a dark and on a
// white page; ink on a panel that the image brings keeps its bright tone.
// test/canvas.test.ts checks places in these images: keep the two in step.

/** Labels and arrows on the canvas between light boxes with black text in them. */
function lightBoxesOnCanvas() {
  const box = (x, title, lines) =>
    `<rect x="${x}" y="80" width="180" height="130" rx="8" fill="#eef2f6"/>` +
    text(x + 90, 112, title, { size: 18, weight: 700, anchor: 'middle' }) +
    lines.map((s, i) => text(x + 90, 138 + i * 20, s, { size: 13, anchor: 'middle' })).join('') +
    // A bar in the box, to look at without a font.
    `<rect x="${x + 30}" y="188" width="120" height="8" fill="#000"/>`;
  const arrow = (x) =>
    `<path d="M${x},145 h44" stroke="#000" stroke-width="3" fill="none"/>` +
    `<path d="M${x + 56},145 l-14,-7 v14 z" fill="#000"/>`;
  return (
    text(20, 40, 'How a page is built', { size: 22, weight: 700 }) +
    box(20, 'Generator', ['reads the templates', 'and writes one file']) +
    box(270, 'Bundler', ['collects the styles', 'and the small scripts']) +
    box(520, 'Uploader', ['compares the hashes', 'and sends the rest']) +
    arrow(206) +
    arrow(456) +
    text(230, 130, 'HTML', { size: 12, anchor: 'middle' }) +
    text(480, 130, 'files', { size: 12, anchor: 'middle' }) +
    `<rect x="20" y="236" width="120" height="8" fill="#000"/>` +
    text(150, 246, 'One run takes about four seconds on a laptop.', { size: 14 })
  );
}

/**
 * Boxes stacked behind each other: thick black outlines, vivid fills and a
 * dark band as a shadow, joined by connectors. The outlines take a tone close
 * to that of the fills, and show against the page and the band all the same.
 */
function stackedBoxesOnCanvas() {
  const stack = (x, y, fill, band, label) =>
    [2, 1, 0]
      .map(
        (k) =>
          `<rect x="${x + k * 10}" y="${y - k * 10}" width="150" height="70" fill="${fill}" stroke="#000" stroke-width="4"/>` +
          `<rect x="${x + k * 10 + 2}" y="${y - k * 10 + 58}" width="146" height="10" fill="${band}"/>`,
      )
      .join('') + text(x + 75, y + 36, label, { size: 17, weight: 700, anchor: 'middle' });
  const wire = (d) => `<path d="${d}" stroke="#000" stroke-width="4" fill="none"/>`;
  return (
    wire('M192,95 H250') +
    wire('M432,95 H490') +
    wire('M325,132 V206') +
    stack(40, 60, '#f0641e', '#5a2106', 'Web') +
    stack(260, 60, '#2ea043', '#0c3316', 'API') +
    stack(480, 60, '#d6409f', '#4d1238', 'Queue') +
    stack(260, 230, '#2f81f7', '#0b2a57', 'Workers') +
    text(40, 290, 'Every tier scales out', { size: 18 })
  );
}

/** Dark colors on the canvas: brown, dark green, navy, maroon and black. */
function darkShapesOnCanvas() {
  return (
    `<rect x="62" y="110" width="26" height="70" fill="#5b3a21"/>` +
    `<circle cx="75" cy="70" r="46" fill="#14532d"/>` +
    `<rect x="160" y="40" width="100" height="140" rx="12" fill="#0d2192"/>` +
    `<path d="M300,180 l55,-140 l55,140 z" fill="#6e0f19"/>` +
    `<circle cx="500" cy="110" r="55" fill="none" stroke="#000" stroke-width="26"/>` +
    text(20, 230, 'Oak & Anchor', { size: 32, weight: 800, fill: '#0d2192' })
  );
}

/** Nine gray steps from black to a middle gray on the canvas. */
const GRAY_STEPS = [0, 18, 36, 54, 72, 90, 108, 126, 144];
function grayStepsOnCanvas() {
  return (
    GRAY_STEPS.map(
      (v, i) =>
        `<rect x="${15 + i * 60}" y="50" width="58" height="60" fill="rgb(${v},${v},${v})"/>` +
        text(44 + i * 60, 132, String(i + 1), { size: 14, anchor: 'middle' }),
    ).join('') + text(20, 34, 'Load, from high to low', { size: 16 })
  );
}

/**
 * A black line that runs from the canvas across vivid boxes of just the
 * brightness its new tone has: on the boxes it would be gone.
 */
function lineOverBoxes() {
  return (
    ['#f0641e', '#2ea043', '#d6409f']
      .map(
        (fill, i) => `<rect x="${50 + i * 180}" y="30" width="150" height="120" fill="${fill}"/>`,
      )
      .join('') +
    `<path d="M20,70 H580 M20,110 H580" stroke="#000" stroke-width="4" fill="none"/>` +
    `<path d="M20,180 H120" stroke="#000" stroke-width="4" fill="none"/>`
  );
}

// Figures on a transparent canvas, and ink that reads on the dark page as it is.

/**
 * A bear, 150 x 190: black outlines, a tan body, white eyes with black pupils.
 * `ink` and `fur` are the attributes of the two colors it is drawn in most.
 */
function bear(x, y, ink = 'fill="#000"', fur = 'fill="#d2b48c"') {
  const blob = (cx, cy, rx, ry, fill) =>
    `<ellipse cx="${x + cx}" cy="${y + cy}" rx="${rx}" ry="${ry}" ${fill}/>`;
  /** A shape with a black outline of 5 pixels. */
  const outlined = (cx, cy, rx, ry, fill) =>
    blob(cx, cy, rx + 5, ry + 5, ink) + blob(cx, cy, rx, ry, fill);
  return (
    outlined(32, 26, 17, 17, fur) +
    outlined(118, 26, 17, 17, fur) +
    outlined(75, 138, 52, 44, fur) +
    outlined(75, 62, 58, 48, fur) +
    blob(75, 142, 32, 28, 'fill="#f0dfc4"') +
    outlined(54, 54, 14, 17, 'fill="#fff"') +
    outlined(96, 54, 14, 17, 'fill="#fff"') +
    blob(58, 57, 7, 9, ink) +
    blob(92, 57, 7, 9, ink) +
    blob(75, 82, 12, 8, ink) +
    blob(75, 97, 9, 5, 'fill="#c2410c"')
  );
}

/** A shield in blue, teal and gold; the wordmark next to it is in the same dark blue. */
function emblemWithWordmark() {
  return (
    `<path d="M20,20 H120 V80 C120,120 90,140 70,150 C50,140 20,120 20,80 z" fill="#14b8a6"/>` +
    `<path d="M20,20 H120 V50 H20 z" fill="#1e40af"/>` +
    `<path d="M70,50 H120 V80 C120,120 90,140 70,150 z" fill="#fbbf24"/>` +
    `<path d="M70,62 l8,18 h20 l-16,12 l6,20 l-18,-12 l-18,12 l6,-20 l-16,-12 h20 z" fill="#fff"/>` +
    text(145, 104, 'Harbor', { size: 52, weight: 800, fill: '#1e40af' })
  );
}

/** Two interlocked bands with gradients from orange to yellow, and a dark wordmark. */
function gradientLinks() {
  return (
    `<defs><linearGradient id="a" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f97316"/><stop offset="1" stop-color="#facc15"/></linearGradient>` +
    `<linearGradient id="b" x1="1" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#ea580c"/><stop offset="1" stop-color="#fde047"/></linearGradient></defs>` +
    `<path fill-rule="evenodd" d="M70,15 l55,35 l-55,35 l-55,-35 z M70,35 l-24,15 l24,15 l24,-15 z" fill="url(#a)"/>` +
    `<path fill-rule="evenodd" d="M70,60 l55,35 l-55,35 l-55,-35 z M70,80 l-24,15 l24,15 l24,-15 z" fill="url(#b)"/>` +
    `<path d="M160,45 h20 v40 h30 v18 h-50 z M225,45 h20 v58 h-20 z M260,45 h22 l20,30 v-30 h20 v58 h-22 l-20,-30 v30 h-20 z" fill="#1f2937"/>`
  );
}

/** Slate-blue letters that read on both pages next to deep red ones that do not. */
function slateAndRed() {
  return (
    text(20, 78, 'Fast', { size: 64, weight: 800, fill: '#991b1b' }) +
    text(165, 78, 'Table', { size: 64, weight: 800, fill: '#94a3b8' }) +
    `<rect x="20" y="96" width="320" height="6" fill="#94a3b8"/>`
  );
}

/** Black, two middle grays and a pale gray: inverted, they have to keep their order. */
const INK_GRAYS = [
  [0, 20, 36],
  [0, 66, 36],
  [140, 116, 12],
  [164, 140, 12],
  [214, 166, 3],
  [214, 180, 3],
];
function grayInk() {
  return INK_GRAYS.map(
    ([v, y, h]) => `<rect x="20" y="${y}" width="400" height="${h}" fill="rgb(${v},${v},${v})"/>`,
  ).join('');
}

/** A white card on the canvas with vivid round icons and text on it. */
function iconsOnCard() {
  const icon = (x, fill, d) =>
    `<circle cx="${x}" cy="70" r="28" fill="${fill}"/><path d="${d}" transform="translate(${x},70)" fill="none" stroke="#fff" stroke-width="5"/>`;
  return (
    `<rect x="10" y="10" width="440" height="190" rx="16" fill="#fff"/>` +
    icon(75, '#e11d48', 'M-10,0 L-3,8 L11,-9') +
    icon(175, '#38bdf8', 'M-11,0 H11') +
    icon(275, '#22c55e', 'M-11,0 H11 M0,-11 V11') +
    icon(375, '#f59e0b', 'M-9,-9 L9,9 M9,-9 L-9,9') +
    ['Remove', 'Less', 'More', 'Close']
      .map((label, i) => text(75 + i * 100, 130, label, { size: 17, anchor: 'middle' }))
      .join('') +
    text(230, 172, 'One click changes the list, two go back', { size: 17, anchor: 'middle' })
  );
}

/** Two rows of block letters, one color each: a dark one, and one that reads on the dark page. */
const LETTER_ROWS = [
  [20, '#3f3f46'],
  [120, '#6b8fc9'],
];
function blockLetters() {
  const row = (y, fill) =>
    `<g fill="${fill}" transform="translate(20,${y})">` +
    // D O T V M, 70 high; the stroke of the O is 24 wide.
    `<path fill-rule="evenodd" d="M0,0 h30 q36,0 36,35 q0,35 -36,35 h-30 z M20,17 v36 h8 q18,0 18,-18 q0,-18 -18,-18 z"/>` +
    `<path fill-rule="evenodd" d="M116,-2 a37,37 0 1 0 0.01,0 z M116,22 a13,13 0 1 1 -0.01,0 z"/>` +
    `<path d="M162,0 h60 v18 h-20 v52 h-20 v-52 h-20 z"/>` +
    `<path d="M226,0 h22 l16,46 l16,-46 h22 l-28,70 h-20 z"/>` +
    `<path d="M312,0 h24 l16,38 l16,-38 h24 v70 h-19 v-40 l-14,32 h-14 l-14,-32 v40 h-19 z"/></g>`;
  return LETTER_ROWS.map(([y, fill]) => row(y, fill)).join('');
}

/**
 * Large colored boxes joined by a few dark arrows, all one connected piece.
 * Hardly any of its edges are arrows, but on the dark page they are gone.
 */
function connectedBoxes() {
  const box = (x, y, fill, label) =>
    `<rect x="${x}" y="${y}" width="170" height="100" fill="${fill}" stroke="#111" stroke-width="3"/>` +
    text(x + 85, y + 42, label, { size: 20, weight: 700, anchor: 'middle' }) +
    text(x + 85, y + 68, 'reads and writes', { size: 14, anchor: 'middle' }) +
    text(x + 85, y + 86, 'the same records', { size: 14, anchor: 'middle' });
  return (
    box(20, 30, '#fdba74', 'Editor') +
    box(260, 30, '#86cdb0', 'Service') +
    box(500, 30, '#a5b4fc', 'Store') +
    box(260, 190, '#fca5a5', 'Backup') +
    `<path d="M190,80 H260 M430,80 H500 M345,130 V190" stroke="#111" stroke-width="3" fill="none"/>` +
    text(20, 215, 'Who writes what', { size: 27, weight: 800 }) +
    text(20, 245, 'The backup runs every night', { size: 17 }) +
    text(460, 245, 'Nothing else has access', { size: 17 })
  );
}

/**
 * A flame graph: warm frames on a ground that fades from light gray to pale
 * yellow. The ground ends two pixels above the bottom of the image, so the
 * whole graph is one piece on a transparent canvas. Bars stand in for words.
 */
function flameGraph() {
  const frames = [
    // x, y (row), width, color, width of the label
    [10, 0, 580, '#da3115', 40],
    [10, 1, 580, '#d52826', 150],
    [10, 2, 300, '#d6c02d', 190],
    [312, 2, 278, '#e47e2a', 180],
    [22, 3, 126, '#f01e14', 96],
    [150, 3, 160, '#f5d92c', 104],
    [314, 3, 276, '#e17f18', 210],
    [22, 4, 22, '#e8300f', 0],
    [314, 4, 112, '#eb5a1e', 90],
    [428, 4, 160, '#efb027', 130],
    [428, 5, 158, '#dfa52a', 120],
    [430, 6, 156, '#d6b32d', 112],
  ];
  return (
    `<defs><linearGradient id="ground" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stop-color="#eeeeee"/><stop offset="95%" stop-color="#eeeeb0"/></linearGradient></defs>` +
    `<rect width="600" height="164" fill="url(#ground)"/>` +
    `<rect x="264" y="10" width="72" height="9" fill="#000000"/>` +
    frames
      .map(([x, row, w, fill, label]) => {
        const y = 30 + row * 17;
        const bar = label
          ? `<rect x="${x + 4}" y="${y + 5}" width="${label}" height="6" fill="#000000"/>`
          : '';
        return `<rect x="${x}" y="${y}" width="${w}" height="16" fill="${fill}"/>${bar}`;
      })
      .join('')
  );
}

/**
 * A square mark cut from a page: an orange sheet that curls away from white
 * paper with small print. The paper is less than a third of the mark and lies
 * along two of its sides.
 */
function markOnPaper() {
  // Lines of small print: x and y of a line, and the widths of its words.
  const print = [
    [26, 106, [6, 9, 5, 11]],
    [30, 112, [8, 5, 12, 6, 7]],
    [34, 118, [5, 10, 7, 9, 5]],
    [34, 124, [11, 6, 5, 13, 6]],
    [30, 130, [7, 12, 5, 8, 9, 6]],
    [26, 136, [6, 8, 13, 5, 10, 7, 6]],
    [26, 142, [12, 5, 7, 9, 6, 11, 5, 8]],
  ];
  return (
    `<defs><linearGradient id="sheet" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffb070"/><stop offset="1" stop-color="#d9570a"/></linearGradient></defs>` +
    `<rect x="20" y="20" width="130" height="130" fill="#ffffff"/>` +
    `<path d="M20,20 H150 V146 C120,140 100,128 98,98 C70,104 26,96 20,58 z" fill="url(#sheet)"/>` +
    print
      .flatMap(([x, y, words]) =>
        words.map((w, i) => {
          const before = words.slice(0, i).reduce((sum, v) => sum + v + 3, 0);
          return `<rect x="${x + before}" y="${y}" width="${w}" height="3" fill="#7f1d1d"/>`;
        }),
      )
      .join('') +
    text(175, 88, 'Papercut', { size: 52, weight: 800 }) +
    ['Cuts drawings out of a page and keeps', 'the paper, the print and the shadows']
      .map((line, i) => text(177, 116 + i * 20, line, { size: 13 }))
      .join('')
  );
}

/**
 * White panels with a thin colored frame and a tab. The large icons leave less
 * than half of the two upper ones white.
 */
function framedPanels() {
  const panel = (x, y, color, label, caption, icons) =>
    `<path d="M${x},${y} h110 v18 h-110 z" fill="${color}"/>` +
    `<rect x="${x + 1}" y="${y + 17}" width="198" height="80" fill="#ffffff" stroke="${color}" stroke-width="2"/>` +
    text(x + 55, y + 13, label, { size: 12, weight: 700, fill: '#ffffff', anchor: 'middle' }) +
    text(x, y + 114, caption, { size: 12 }) +
    icons.map((icon, i) => icon(x + 36 + i * 64, y + 57)).join('');
  const ring = (outer, inner) => (cx, cy) =>
    `<circle cx="${cx}" cy="${cy}" r="29" fill="${outer}"/><circle cx="${cx}" cy="${cy}" r="12" fill="${inner}"/>`;
  const tile = (outer, inner) => (cx, cy) =>
    `<rect x="${cx - 27}" y="${cy - 27}" width="54" height="54" rx="8" fill="${outer}"/><path d="M${cx - 12},${cy + 12} L${cx},${cy - 14} L${cx + 12},${cy + 12} z" fill="${inner}"/>`;
  return (
    panel(20, 50, '#a16207', 'Browsers', 'Every version of the last five years', [
      ring('#22a45a', '#2563eb'),
      ring('#f97316', '#4338ca'),
      ring('#0ea5e9', '#facc15'),
    ]) +
    panel(260, 50, '#1d4ed8', 'Servers', 'One binary without dependencies', [
      tile('#16a34a', '#facc15'),
      tile('#e11d48', '#fde68a'),
      tile('#7c3aed', '#f9a8d4'),
    ]) +
    panel(20, 180, '#1d4ed8', 'Phones', 'Through the same web page', [
      tile('#0d9488', '#fde047'),
      ring('#ea580c', '#1e3a8a'),
    ]) +
    panel(260, 180, '#a16207', 'Desktops', 'As an application of its own', [
      ring('#db2777', '#fbbf24'),
    ]) +
    text(20, 34, 'One build runs in all of these places', { size: 19, weight: 700 })
  );
}

/**
 * A pale blue animal that the lower edge of the picture cuts off, so its white
 * belly ends at the rim, between two black brackets.
 */
function cutOffMascot() {
  return (
    `<path d="M70,176 V64 C70,34 86,18 112,18 H148 C174,18 190,34 190,64 V176 z" fill="#111111"/>` +
    `<path d="M75,176 V64 C75,38 90,23 112,23 H148 C170,23 185,38 185,64 V176 z" fill="#a0c4d8"/>` +
    `<path d="M90,176 V136 C90,108 106,98 130,98 C154,98 170,108 170,136 V176 z" fill="#e2edf2"/>` +
    [104, 156]
      .map(
        (cx) =>
          `<circle cx="${cx}" cy="58" r="21" fill="#111111"/><circle cx="${cx}" cy="58" r="17" fill="#ffffff"/><circle cx="${cx + 4}" cy="60" r="7" fill="#111111"/>`,
      )
      .join('') +
    `<ellipse cx="130" cy="82" rx="11" ry="7" fill="#111111"/><rect x="124" y="88" width="12" height="9" fill="#ffffff"/>` +
    `<path d="M44,24 C16,64 16,130 44,170" fill="none" stroke="#000000" stroke-width="13"/>` +
    `<path d="M216,24 C244,64 244,130 216,170" fill="none" stroke="#000000" stroke-width="13"/>` +
    `<path d="M276,97 h52 M302,71 v52" fill="none" stroke="#000000" stroke-width="13"/>`
  );
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const flow = svgDoc(640, 400, flowchart());

  // opaque light graphics
  await save(
    'flowchart-white.png',
    await render(flow).flatten({ background: '#fff' }).png().toBuffer(),
  );
  await save(
    'chart-series.png',
    await render(svgDoc(640, 400, chart()))
      .flatten({ background: '#fff' })
      .png()
      .toBuffer(),
  );
  await save(
    'ui-light.png',
    await render(svgDoc(720, 450, uiLight()))
      .flatten({ background: '#fff' })
      .png()
      .toBuffer(),
  );
  await save(
    'diagram-highlight.png',
    await render(svgDoc(640, 400, highlightDiagram()))
      .flatten({ background: '#fff' })
      .png()
      .toBuffer(),
  );
  await save(
    'text-thin.png',
    await render(svgDoc(640, 400, thinText()))
      .flatten({ background: '#fff' })
      .png()
      .toBuffer(),
  );
  await save(
    'diagram-cream.png',
    await render(
      svgDoc(
        640,
        400,
        flowchart({ bg: '#fdf6e3', fill: '#eee8d5', ink: '#586e75', label: '#073642' }),
      ),
    )
      .flatten({ background: '#fdf6e3' })
      .png()
      .toBuffer(),
  );

  // the same flowchart in every encoding the spec lists
  await save(
    'diagram-jpeg.jpg',
    await render(flow).flatten({ background: '#fff' }).jpeg({ quality: 60 }).toBuffer(),
  );
  await save(
    'diagram-palette.png',
    await render(flow)
      .flatten({ background: '#fff' })
      .png({ palette: true, colours: 32 })
      .toBuffer(),
  );
  await save(
    'diagram-16bit.png',
    await render(flow).flatten({ background: '#fff' }).toColourspace('rgb16').png().toBuffer(),
  );
  await save(
    'diagram-gray.png',
    await render(flow).flatten({ background: '#fff' }).greyscale().png().toBuffer(),
  );
  await save(
    'diagram-lossless.webp',
    await render(flow).flatten({ background: '#fff' }).webp({ lossless: true }).toBuffer(),
  );
  await save(
    'diagram-lossy.webp',
    await render(flow).flatten({ background: '#fff' }).webp({ quality: 75 }).toBuffer(),
  );
  await save(
    'diagram-p3.png',
    await render(svgDoc(640, 400, highlightDiagram()))
      .flatten({ background: '#fff' })
      .withIccProfile('p3')
      .png()
      .toBuffer(),
  );

  // transparent backgrounds
  await save(
    'logo-black-transparent.png',
    await render(svgDoc(420, 108, wordmark('#000000')))
      .png()
      .toBuffer(),
  );
  await save(
    'logo-vivid-transparent.png',
    await render(svgDoc(420, 108, wordmark('#e5532d')))
      .png()
      .toBuffer(),
  );
  await save(
    'logo-white-transparent.png',
    await render(svgDoc(420, 108, wordmark('#ffffff')))
      .png()
      .toBuffer(),
  );
  await save(
    'logo-mixed-transparent.png',
    await render(svgDoc(420, 108, wordmark('#1b1f23', '#2f81f7')))
      .png()
      .toBuffer(),
  );
  // A vivid logo with a hard black drop shadow: it already reads on a dark
  // page, and inverting the shadow would only damage it.
  await save(
    'logo-shadow-transparent.png',
    await render(
      svgDoc(
        420,
        108,
        `<g transform="translate(6,6)">${wordmark('#0a0a0a')}</g>${wordmark('#e02020')}`,
      ),
    )
      .png()
      .toBuffer(),
  );
  await save(
    'diagram-black-transparent.png',
    await render(svgDoc(640, 400, flowchart({ bg: null, fill: 'none' })))
      .png()
      .toBuffer(),
  );
  await save(
    'screenshot-shadow.png',
    await render(svgDoc(640, 420, screenshotWithShadow()))
      .png()
      .toBuffer(),
  );

  // already dark
  await save(
    'diagram-dark.png',
    await render(
      svgDoc(
        640,
        400,
        flowchart({ bg: '#1e1e2e', fill: '#313244', ink: '#cdd6f4', accent: '#89b4fa' }),
      ),
    )
      .flatten({ background: '#1e1e2e' })
      .png()
      .toBuffer(),
  );

  // photographic content
  const photo = photoPixels(640, 426);
  await save('photo.jpg', await photo.clone().jpeg({ quality: 86 }).toBuffer());
  await save('photo.png', await photoPixels(320, 213, 21).png().toBuffer());
  const photoHref = `data:image/jpeg;base64,${(await photoPixels(300, 206, 11).jpeg({ quality: 88 }).toBuffer()).toString('base64')}`;
  await save(
    'ui-with-photo.png',
    await render(svgDoc(720, 450, uiLight({ photoHref })))
      .flatten({ background: '#fff' })
      .png()
      .toBuffer(),
  );

  // round 2A: kept regions, frames, lifted hues, photos at the edge
  await save(
    'diagram-boxes-transparent.png',
    await render(svgDoc(650, 360, boxesOnCanvas()))
      .png()
      .toBuffer(),
  );
  await save(
    'logo-mark-transparent.png',
    await render(svgDoc(300, 108, markWithWordmark()))
      .png()
      .toBuffer(),
  );
  await save(
    'figure-photo.png',
    await render(svgDoc(560, 360, photoFigure(photoHref)))
      .flatten({ background: '#fff' })
      .png()
      .toBuffer(),
  );
  await save(
    'diagram-clipart.png',
    await render(svgDoc(640, 360, clipartDiagram()))
      .flatten({ background: '#fff' })
      .png()
      .toBuffer(),
  );
  await save(
    'diagram-framed.png',
    await render(svgDoc(640, 400, framedDiagram()))
      .flatten({ background: '#fff' })
      .png()
      .toBuffer(),
  );
  await save(
    'shapes-holes.png',
    await render(svgDoc(640, 360, shapesWithHoles()))
      .flatten({ background: '#fff' })
      .png()
      .toBuffer(),
  );
  await save(
    'diagram-dark-boxes.png',
    await render(svgDoc(640, 300, darkBoxes()))
      .flatten({ background: '#fff' })
      .png()
      .toBuffer(),
  );
  await save(
    'lines-blue.png',
    await render(svgDoc(640, 300, blueLines()))
      .flatten({ background: '#fff' })
      .png()
      .toBuffer(),
  );
  const edgeHref = `data:image/jpeg;base64,${(await photoPixels(300, 200, 31).jpeg({ quality: 88 }).toBuffer()).toString('base64')}`;
  await save(
    'screenshot-photo-edge.png',
    await render(svgDoc(640, 400, screenshotPhotoAtEdge(edgeHref)))
      .flatten({ background: '#fff' })
      .png()
      .toBuffer(),
  );

  // round 3A: pale photo patches (skip), a sequential color scale (monotonic)
  const patches = [];
  for (let k = 0; k < 9; k++)
    patches.push(await palePhotoHref(56, 56, 40 + k, k === 4 || k === 7 ? 0.7 : 0.16));
  await save(
    'figure-pale-patches.png',
    await render(svgDoc(640, 360, palePatchFigure(patches)))
      .flatten({ background: '#fff' })
      .png()
      .toBuffer(),
  );
  await save(
    'chart-sequential-scale.png',
    await render(svgDoc(640, 360, contourPlot()))
      .flatten({ background: '#fff' })
      .png()
      .toBuffer(),
  );

  // round 6: color scales, and their look-alikes
  const scaleFixture = async (name, w, h, body) =>
    save(
      name,
      await render(svgDoc(w, h, body))
        .flatten({ background: '#fff' })
        .png()
        .toBuffer(),
    );
  await scaleFixture(
    'heatmap-blues.png',
    560,
    400,
    heatmapGapped('heatmap-blues.png', SCALES.blues, {
      gap: 2,
      steps: smoothSteps(11, SCALES.blues.length),
      title: 'Sessions per weekday',
    }),
  );
  await scaleFixture(
    'heatmap-ylorrd.png',
    560,
    400,
    heatmapGapped('heatmap-ylorrd.png', SCALES.ylorrd, {
      gap: 3,
      steps: randomSteps(3, SCALES.ylorrd.length, 9),
      annotate: true,
      title: 'Latency by weekday (ms)',
    }),
  );
  await scaleFixture(
    'heatmap-viridis.png',
    560,
    400,
    heatmapGapped('heatmap-viridis.png', SCALES.viridis, {
      gap: 1,
      steps: diagonalSteps(SCALES.viridis.length),
      title: 'Load by weekday',
    }),
  );
  await scaleFixture(
    'heatmap-contributions.png',
    580,
    190,
    contributionCalendar('heatmap-contributions.png'),
  );
  await scaleFixture(
    'heatmap-flush-greens.png',
    560,
    360,
    heatmapFlush('heatmap-flush-greens.png', SCALES.greens, {
      steps: smoothSteps(17, SCALES.greens.length, 0.3),
      title: 'Coverage',
    }),
  );
  await scaleFixture(
    'heatmap-flush-ylgnbu.png',
    560,
    360,
    heatmapFlush('heatmap-flush-ylgnbu.png', SCALES.ylgnbu, {
      steps: randomSteps(29, SCALES.ylgnbu.length, 12),
      title: 'Depth',
    }),
  );
  await scaleFixture('heatmap-legend.png', 580, 380, heatmapWithLegend('heatmap-legend.png'));
  await scaleFixture('chart-categorical.png', 640, 400, categoricalChart());
  await scaleFixture('diagram-pastel.png', 640, 380, pastelDiagram());
  await save(
    'logo-gradient-mark.png',
    await render(svgDoc(420, 108, gradientMark()))
      .png()
      .toBuffer(),
  );
  await save('scales.json', JSON.stringify(scaleGeometry) + '\n');

  // drop shadows on paper (round 6)
  const shadows = await render(svgDoc(640, 380, shadowDiagram()))
    .png()
    .toBuffer();
  await save('diagram-shadow.png', shadows);
  await save('diagram-shadow-noisy.png', await withPaperNoise(shadows, 61));

  // round 11: panels on a transparent canvas
  for (const [name, w, h, body] of [
    ['window-dark-shadow.png', 640, 420, darkWindowWithShadow()],
    ['window-dark-pane.png', 640, 420, darkWindowWithShadow({ pane: true })],
    ['window-dark-rounded.png', 560, 340, darkWindowRounded()],
    ['card-dark-padding.png', 640, 340, darkCardWithPadding()],
    ['logo-dark-badge.png', 420, 108, wordmarkWithBadge()],
    ['panel-dark-half.png', 640, 300, halfPanelHalfText()],
    ['logo-gray-plate.png', 300, 280, markOnGrayPlate()],
  ]) {
    await save(
      name,
      await render(svgDoc(w, h, body))
        .png()
        .toBuffer(),
    );
  }

  // round 15: ink on a transparent canvas
  for (const [name, w, h, body] of [
    ['canvas-light-boxes.png', 720, 270, lightBoxesOnCanvas()],
    ['canvas-stacked-boxes.png', 680, 330, stackedBoxesOnCanvas()],
    ['canvas-dark-shapes.png', 580, 250, darkShapesOnCanvas()],
    ['canvas-gray-steps.png', 570, 150, grayStepsOnCanvas()],
    ['canvas-line-over-box.png', 600, 200, lineOverBoxes()],
    [
      'canvas-mascot.png',
      460,
      210,
      bear(10, 10) + text(190, 130, 'Honeybear', { size: 48, weight: 800, fill: '#000' }),
    ],
    ['canvas-mascot-only.png', 170, 210, bear(10, 10)],
    ['canvas-emblem.png', 340, 170, emblemWithWordmark()],
    ['canvas-gradient-mark.png', 340, 145, gradientLinks()],
    ['canvas-slate-red.png', 360, 120, slateAndRed()],
    ['canvas-gray-ink.png', 440, 200, grayInk()],
    ['canvas-card-icons.png', 460, 210, iconsOnCard()],
    ['canvas-letters.png', 435, 210, blockLetters()],
    ['canvas-connected-boxes.png', 690, 310, connectedBoxes()],
    ['canvas-mark-on-paper.png', 430, 170, markOnPaper()],
    ['canvas-framed-panels.png', 480, 310, framedPanels()],
    ['canvas-cut-off-mascot.png', 350, 176, cutOffMascot()],
  ]) {
    await save(
      name,
      await render(svgDoc(w, h, body))
        .png()
        .toBuffer(),
    );
  }

  // The same letters after lossy compression: many pixel values, one color each.
  await save(
    'canvas-letters.webp',
    await render(svgDoc(435, 210, blockLetters()))
      .webp({ quality: 45, alphaQuality: 60 })
      .toBuffer(),
  );

  // signals disagree
  await save(
    'banner-gradient.png',
    await render(svgDoc(800, 240, gradientBanner()))
      .png()
      .toBuffer(),
  );

  // unsupported inputs
  await save(
    'icon-12.png',
    await render(
      svgDoc(12, 12, `<path d="M2,6 l3,3 l5,-6" fill="none" stroke="#000" stroke-width="2"/>`),
    )
      .png()
      .toBuffer(),
  );
  const frameA = await render(
    svgDoc(
      120,
      80,
      `<rect width="120" height="80" fill="#fff"/><circle cx="30" cy="40" r="20" fill="#000"/>`,
    ),
  )
    .flatten({ background: '#fff' })
    .raw()
    .toBuffer();
  const frameB = await render(
    svgDoc(
      120,
      80,
      `<rect width="120" height="80" fill="#fff"/><circle cx="90" cy="40" r="20" fill="#000"/>`,
    ),
  )
    .flatten({ background: '#fff' })
    .raw()
    .toBuffer();
  const strip = () =>
    sharp(Buffer.concat([frameA, frameB]), {
      raw: { width: 120, height: 160, channels: 3, pageHeight: 80 },
    });
  await save(
    'animated.gif',
    await strip()
      .gif({ delay: [400, 400], loop: 0 })
      .toBuffer(),
  );
  await save(
    'animated.webp',
    await strip()
      .webp({ delay: [400, 400], loop: 0, lossless: true })
      .toBuffer(),
  );
  await save('animated.png', apng(120, 80, [frameA, frameB]));

  // --- SVG fixtures ---
  const svgFile = (name, w, h, body, attrs = '') => save(name, svgDoc(w, h, body, attrs) + '\n');
  await svgFile(
    'svg-attributes.svg',
    480,
    240,
    `<rect width="480" height="240" fill="#FFF"/>` +
      `<rect x="20" y="20" width="130" height="80" rx="8" fill="#dbeafe" stroke="rgb(29, 78, 216)" stroke-width="2"/>` +
      `<rect x="175" y="20" width="130" height="80" rx="8" fill="hsl(138, 76%, 93%)" stroke="darkgreen" stroke-width="2"/>` +
      `<rect x="330" y="20" width="130" height="80" rx="8" fill="rgba(255, 235, 59, 0.6)" stroke="#000a" stroke-width="2"/>` +
      `<path d="M150,60 h25 M305,60 h25" stroke="black" stroke-width="2" fill="none"/>` +
      `<circle cx="85" cy="170" r="36" fill="#ff7f0e"/><circle cx="240" cy="170" r="36" fill="#1f77b4"/><circle cx="395" cy="170" r="36" fill="Crimson" stroke="#333" stroke-width="3"/>`,
  );
  await svgFile(
    'svg-style-block.svg',
    480,
    240,
    `<style>\n  .page { fill: #ffffff; }\n  .box { fill: #f6f8fa; stroke: #24292f; stroke-width: 2; }\n  .box.hot { fill: #ffff00; }\n  .wire { stroke: #57606a; stroke-width: 2; fill: none; }\n  circle:hover { fill: red; }\n  @media (min-width: 100px) { .dot { fill: #0969da; } }\n  /* .ghost { fill: #123456; } */\n</style>` +
      `<rect class="page" width="480" height="240"/>` +
      `<rect class="box" x="30" y="40" width="160" height="70" rx="6"/><rect class="box hot" x="290" y="40" width="160" height="70" rx="6"/>` +
      `<path class="wire" d="M190,75 h100"/><circle class="dot" cx="110" cy="175" r="28"/><circle class="dot" cx="370" cy="175" r="28" style="fill: #cf222e; stroke: black; stroke-width: 3"/>`,
  );
  await svgFile(
    'svg-default-fill.svg',
    320,
    120,
    `<path d="M20,20 h60 v60 h-60 z M40,40 v20 h20 v-20 z" fill-rule="evenodd"/>` +
      `<rect x="100" y="20" width="200" height="16"/><rect x="100" y="48" width="160" height="16"/><rect x="100" y="76" width="180" height="16"/>` +
      `<circle cx="50" cy="100" r="8" stroke="black" stroke-width="2" fill="none"/>`,
  );
  await svgFile(
    'svg-current-color.svg',
    320,
    120,
    `<g fill="currentColor" stroke="currentColor"><path d="M20,60 l30,-40 l30,40 l-30,40 z" stroke-width="0"/>` +
      `<rect x="100" y="30" width="200" height="14" stroke="none"/><rect x="100" y="56" width="150" height="14" stroke="none"/><path d="M100,92 h200" stroke-width="4" fill="none"/></g>`,
  );
  await svgFile(
    'svg-gradient.svg',
    480,
    240,
    `<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#dbeafe"/></linearGradient>` +
      `<linearGradient id="bar" x1="0" y1="0" x2="1" y2="0"><stop offset="0" style="stop-color: #0969da"/><stop offset="1" style="stop-color:#8250df; stop-opacity: 1"/></linearGradient>` +
      `<radialGradient id="ink"><stop offset="0"/><stop offset="1" stop-color="#57606a"/></radialGradient></defs>` +
      `<rect width="480" height="240" fill="#ffffff"/><rect x="20" y="20" width="440" height="110" rx="8" fill="url(#sky)" stroke="#d0d7de"/>` +
      `<rect x="40" y="160" width="300" height="24" rx="12" fill="url(#bar)"/><circle cx="410" cy="180" r="36" fill="url(#ink)"/>`,
  );
  const dot = (
    await sharp(
      Buffer.from(
        svgDoc(
          64,
          64,
          `<rect width="64" height="64" fill="#fff"/><circle cx="32" cy="32" r="24" fill="#d62728"/>`,
        ),
      ),
    )
      .png()
      .toBuffer()
  ).toString('base64');
  await svgFile(
    'svg-embedded-raster.svg',
    320,
    160,
    `<rect width="320" height="160" fill="#ffffff"/><image x="20" y="20" width="120" height="120" xlink:href="data:image/png;base64,${dot}"/>` +
      `<rect x="170" y="40" width="130" height="16" fill="#000"/><rect x="170" y="70" width="100" height="16" fill="#000"/>`,
  );
  await svgFile(
    'svg-themed.svg',
    320,
    120,
    `<style>\n  .ink { fill: #24292f; }\n  @media (prefers-color-scheme: dark) {\n    .ink { fill: #f0f6fc; }\n  }\n</style>` +
      `<rect class="ink" x="20" y="20" width="280" height="20"/><rect class="ink" x="20" y="56" width="200" height="20"/><circle class="ink" cx="40" cy="98" r="12"/>`,
  );
  await svgFile(
    'svg-color-filter.svg',
    320,
    120,
    `<defs><filter id="sepia"><feColorMatrix type="matrix" values="0.39 0.77 0.19 0 0  0.35 0.69 0.17 0 0  0.27 0.53 0.13 0 0  0 0 0 1 0"/></filter></defs>` +
      `<rect width="320" height="120" fill="#ffffff"/><g filter="url(#sepia)"><rect x="20" y="20" width="120" height="80" fill="#1f77b4"/><rect x="180" y="20" width="120" height="80" fill="#2ca02c"/></g>`,
  );
  await svgFile(
    'svg-mask.svg',
    320,
    160,
    `<defs><mask id="hole"><rect width="320" height="160" fill="white"/><circle cx="160" cy="80" r="30" fill="black"/><rect x="60" y="30" width="40" height="20"/></mask></defs>` +
      `<rect width="320" height="160" fill="#ffffff"/><rect x="60" y="30" width="200" height="100" rx="12" fill="#24292f" mask="url(#hole)"/>`,
  );
  await svgFile(
    'svg-dark.svg',
    320,
    160,
    `<rect width="320" height="160" fill="#0d1117"/><rect x="20" y="20" width="130" height="50" rx="6" fill="#161b22" stroke="#30363d"/><rect x="170" y="20" width="130" height="50" rx="6" fill="#161b22" stroke="#30363d"/>` +
      `<path d="M150,45 h20" stroke="#8b949e" stroke-width="2"/><rect x="20" y="100" width="280" height="12" fill="#c9d1d9"/><rect x="20" y="124" width="200" height="12" fill="#8b949e"/>`,
  );
  await svgFile(
    'svg-foreign-object.svg',
    320,
    120,
    `<rect width="320" height="120" fill="#ffffff"/><rect x="10" y="10" width="300" height="100" fill="#f6f8fa" stroke="#24292f"/>` +
      `<foreignObject x="20" y="20" width="280" height="80"><div xmlns="http://www.w3.org/1999/xhtml" style="color: #24292f; font: 14px sans-serif">HTML inside SVG</div></foreignObject>`,
  );
  // A dark panel with a transparent margin, as terminal recorders export it:
  // light lines on a dark rounded rectangle. Already dark, whatever surrounds it.
  await svgFile(
    'svg-dark-panel.svg',
    360,
    200,
    `<rect x="20" y="20" width="320" height="160" rx="10" fill="#1e1e2e"/>` +
      `<circle cx="40" cy="38" r="5" fill="#f38ba8"/><circle cx="56" cy="38" r="5" fill="#f9e2af"/><circle cx="72" cy="38" r="5" fill="#a6e3a1"/>` +
      [220, 150, 260, 90, 190]
        .map(
          (w, i) =>
            `<rect x="40" y="${62 + i * 22}" width="${w}" height="8" fill="${['#cdd6f4', '#89b4fa', '#cdd6f4', '#a6e3a1', '#cdd6f4'][i]}"/>`,
        )
        .join(''),
  );
  // Ink on a transparent canvas. Bars stand in for words: what an SVG shows
  // here must not depend on the fonts of the machine.
  const words = (x, y, widths, attrs, height = 10) =>
    widths
      .map(
        (w, i) =>
          `<rect ${attrs} x="${x + widths.slice(0, i).reduce((a, b) => a + b + 8, 0)}" y="${y}" width="${w}" height="${height}"/>`,
      )
      .join('');
  // One rule paints the labels on the canvas and the text in the panel.
  await svgFile(
    'svg-canvas-shared.svg',
    480,
    240,
    `<style>\n  .ink { fill: #1f2328; }\n  .wire { stroke: #1f2328; stroke-width: 3; fill: none; }\n  .box { fill: #eef2f6; }\n</style>` +
      `<rect class="box" x="10" y="32" width="460" height="176" rx="6"/>` +
      words(30, 60, [40, 60, 24, 90], 'class="ink"') +
      words(30, 84, [70, 50, 110], 'class="ink"') +
      words(30, 150, [60, 30, 34, 80], 'class="ink"') +
      words(30, 174, [36, 82, 60], 'class="ink"') +
      `<path class="wire" d="M30,120 H450"/>` +
      words(10, 8, [80, 50, 100], 'class="ink"', 14) +
      words(10, 218, [40, 90, 30, 60], 'class="ink"', 14) +
      `<path class="wire" d="M300,225 H450"/>`,
  );
  // Black text on a panel of 85% white, and on the canvas around it.
  await svgFile(
    'svg-canvas-translucent.svg',
    480,
    240,
    `<rect x="10" y="32" width="460" height="176" rx="8" fill="#ffffff" fill-opacity="0.85"/>` +
      words(30, 60, [60, 90, 40, 70], 'fill="#000000"') +
      words(30, 84, [80, 30, 110], 'fill="#000000"') +
      words(30, 150, [40, 90, 30, 60], 'fill="#000000"') +
      words(10, 8, [80, 50, 100], 'fill="#000000"', 14) +
      words(10, 218, [40, 90, 30, 60], 'fill="#000000"', 14),
  );
  // Navy on a panel of 50% light gray that fills the image: on a white page
  // the dark panel comes out middle gray, and the ink on it is gone.
  await svgFile(
    'svg-canvas-half-panel.svg',
    480,
    160,
    `<rect width="480" height="160" fill="#e5e5e5" opacity="0.5"/>` +
      `<path d="M190,70 l50,-50 l50,50 l-50,30 z" fill="#31369e"/>` +
      words(120, 116, [60, 90, 70], 'fill="#1d2167"', 14),
  );
  // The bear again. One rule paints its outlines and pupils and the text,
  // another its fur and a line under the text that is no part of it.
  await svgFile(
    'svg-canvas-mascot.svg',
    460,
    210,
    `<style>\n  .ink { fill: #000000; }\n  .fur { fill: #d2b48c; }\n</style>` +
      bear(10, 10, 'class="ink"', 'class="fur"') +
      `<g class="ink">` +
      words(190, 60, [60, 90, 40], '', 26) +
      words(190, 110, [40, 50, 120], '', 26) +
      `</g><rect class="fur" x="190" y="160" width="250" height="8"/>`,
  );
  // A mark with gradients: its colors show nowhere as they are written.
  await svgFile('svg-canvas-gradient-mark.svg', 340, 145, gradientLinks());
  await svgFile('svg-canvas-flame-graph.svg', 600, 166, flameGraph());
  console.log(`fixtures written to ${OUT}`);
}

await main();
