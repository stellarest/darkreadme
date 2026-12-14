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

// --- tiny hand-rolled encoders for formats sharp cannot write ----------------

// --- round 2A: kept regions ---------------------------------------------------
// Geometry used by test/fixtures-kept.test.ts: keep the two in step.

/** Colored boxes with black text on a transparent canvas, joined by black connectors. */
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
  console.log(`fixtures written to ${OUT}`);
}

await main();
