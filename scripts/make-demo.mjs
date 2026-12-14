// Generates the README images in docs/images/.
//
// Everything is drawn here from scratch (SVG rasterized by sharp, or pixels
// computed procedurally); no third-party image is used. "Lumen" is a made-up
// product. The dark variants in the comparison figures come from darkreadme
// itself (dist/), with default settings, so the figures show what the tool
// does and nothing else.
//
// Output:
//   logo.png, architecture.png, chart.png   source images the README shows
//                                           through <picture>; their dark
//                                           variants are made by
//                                           `node dist/cli.js --write README.md`
//   hero.png                                original next to darkreadme
//   hero-animated.gif                       the same, original fading into darkreadme
//   vs-invert.png                           CSS invert filter next to darkreadme
//   skips.png                               images darkreadme leaves alone, with the reason
//
// The script fails when an image does not get the decision the README
// describes, instead of drawing a figure that says something untrue.
// Text rendering depends on the fonts of the machine, so the files are
// committed. Re-run with `npm run demo` only when a picture changes, then run
// `node dist/cli.js --write README.md` to regenerate the dark variants.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { classifyImage, convertImage, createDarkTransform } from '../dist/index.js';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'images');
const FONT = 'Helvetica, Arial, sans-serif';
const MONO = 'Menlo, Consolas, monospace';
const PAGE = '#0d1117';
const CAPTION = '#9198a1';
const INK = '#1f2328';
const MUTED = '#59636e';

const svgDoc = (w, h, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;
const render = (svg) => sharp(Buffer.from(svg));
const save = (name, data) => writeFile(join(OUT, name), data);
const dataUri = (buf, mime = 'image/png') => `data:${mime};base64,${buf.toString('base64')}`;
const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const text = (
  x,
  y,
  s,
  { size = 15, fill = INK, weight = 400, anchor = 'start', font = FONT } = {},
) =>
  `<text x="${x}" y="${y}" font-family="${font}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}" fill="${fill}">${escapeXml(s)}</text>`;

// --- deterministic noise and a photograph-like picture ----------------------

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
    const sx = (x - x0) ** 2 * (3 - 2 * (x - x0));
    const sy = (y - y0) ** 2 * (3 - 2 * (y - y0));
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

/** A coastline at dusk with the statistics of a photograph: gradients, texture, grain. */
function photoPixels(w, h, seed = 3) {
  const noise = valueNoise(seed);
  const detail = valueNoise(seed + 1);
  const rand = mulberry32(seed + 2);
  const data = Buffer.alloc(w * h * 3);
  const mix = (a, b, t) => a + (b - a) * t;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const v = y / h;
      const sky = Math.min(1, v / 0.55);
      let r = mix(70, 250, sky ** 1.8);
      let g = mix(60, 150, sky ** 1.4);
      let b = mix(140, 110, sky);
      const cloud = Math.max(0, fbm(noise, u * 4, v * 10) - 0.5) * 2;
      r = mix(r, 255, cloud * 0.7);
      g = mix(g, 200, cloud * 0.7);
      b = mix(b, 190, cloud * 0.7);
      const sun = Math.exp(-(((u - 0.3) * 5) ** 2 + ((v - 0.52) * 7) ** 2));
      r += 60 * sun;
      g += 55 * sun;
      b += 20 * sun;
      if (v > 0.56) {
        // sea: darker with depth, waves as streaks of noise, sun reflection
        const depth = (v - 0.56) / 0.44;
        const wave = fbm(detail, u * 60, v * 200, 3) - 0.5;
        const glint = Math.exp(-(((u - 0.3) * 6) ** 2)) * (1 - depth) * (wave > 0.05 ? 1 : 0.3);
        r = mix(150, 20, depth) + wave * 60 + 120 * glint;
        g = mix(90, 40, depth) + wave * 50 + 100 * glint;
        b = mix(110, 70, depth) + wave * 40 + 40 * glint;
      }
      // a headland on the right: rises from the sea, rough top, textured rock
      const rise = Math.min(1, Math.max(0, (u - 0.52) / 0.2));
      const top = 0.56 - 0.13 * rise * rise * (3 - 2 * rise) - 0.05 * fbm(noise, u * 9 + 11, 7, 5);
      if (v > top && v < 0.56 + 0.04 * rise) {
        const tex = fbm(detail, u * 50, v * 50, 4) - 0.5;
        const lit = Math.max(0, 0.6 - u) * 60;
        r = 45 + lit + tex * 60;
        g = 38 + lit * 0.6 + tex * 50;
        b = 52 + tex * 40;
      }
      const grain = (rand() - 0.5) * 12;
      const i = (y * w + x) * 3;
      data[i] = Math.max(0, Math.min(255, r + grain));
      data[i + 1] = Math.max(0, Math.min(255, g + grain));
      data[i + 2] = Math.max(0, Math.min(255, b + grain));
    }
  }
  return sharp(data, { raw: { width: w, height: h, channels: 3 } });
}

// --- the source images --------------------------------------------------------

/** The darkreadme logo: a crescent on a vivid tile and a dark wordmark, transparent. */
function logoSvg() {
  const w = 760;
  const h = 200;
  const tile =
    `<rect x="20" y="20" width="160" height="160" rx="36" fill="#8250df"/>` +
    `<mask id="m"><rect width="${w}" height="${h}" fill="#fff"/><circle cx="124" cy="84" r="48" fill="#000"/></mask>` +
    `<circle cx="96" cy="104" r="52" fill="#ffffff" mask="url(#m)"/>`;
  const word = text(214, 136, 'darkreadme', { size: 96, weight: 700, fill: INK });
  return svgDoc(w, h, tile + word);
}

const arrowHead = `<marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="${INK}"/></marker>`;

function box(x, y, w, h, title, sub, { fill = '#ffffff', stroke = INK } = {}) {
  return (
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="2"/>` +
    text(x + w / 2, y + h / 2 - (sub ? 2 : -6), title, {
      anchor: 'middle',
      size: 17,
      weight: 700,
    }) +
    (sub ? text(x + w / 2, y + h / 2 + 20, sub, { anchor: 'middle', size: 13, fill: MUTED }) : '')
  );
}

function chip(x, y, label, fill, ink = INK) {
  const w = label.length * 8 + 18;
  return (
    `<rect x="${x}" y="${y}" width="${w}" height="22" rx="11" fill="${fill}"/>` +
    text(x + w / 2, y + 16, label, { anchor: 'middle', size: 12, weight: 700, fill: ink })
  );
}

function line(x1, y1, x2, y2, label, { dashed = false, dx = 0, dy = -8 } = {}) {
  return (
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${INK}" stroke-width="2"${dashed ? ' stroke-dasharray="6 5"' : ''} marker-end="url(#a)"/>` +
    (label
      ? text((x1 + x2) / 2 + dx, (y1 + y2) / 2 + dy, label, {
          anchor: 'middle',
          size: 13,
          fill: MUTED,
        })
      : '')
  );
}

/** Architecture of a made-up photo service: logo, boxes, pastel fills, chips, a photo. */
function architectureSvg(photoHref) {
  const w = 960;
  const h = 540;
  const logo =
    `<circle cx="52" cy="50" r="22" fill="#fb8500"/>` +
    `<circle cx="52" cy="50" r="9" fill="#ffffff"/>` +
    [0, 60, 120, 180, 240, 300]
      .map((a) => {
        const r = (a * Math.PI) / 180;
        return `<circle cx="${52 + 15.5 * Math.cos(r)}" cy="${50 + 15.5 * Math.sin(r)}" r="2.6" fill="#ffffff"/>`;
      })
      .join('');
  const title =
    text(86, 47, 'Lumen', { size: 26, weight: 700 }) +
    text(86, 69, 'photo service architecture', { size: 14, fill: MUTED });
  // client: a small app window with a photo in it
  const client =
    `<rect x="30" y="140" width="230" height="250" rx="12" fill="#ffffff" stroke="${INK}" stroke-width="2"/>` +
    `<line x1="30" y1="172" x2="260" y2="172" stroke="${INK}" stroke-width="2"/>` +
    `<circle cx="48" cy="156" r="5" fill="#cf222e"/><circle cx="64" cy="156" r="5" fill="#bf8700"/><circle cx="80" cy="156" r="5" fill="#1a7f37"/>` +
    `<image x="46" y="186" width="198" height="132" href="${photoHref}"/>` +
    `<rect x="46" y="330" width="120" height="10" rx="5" fill="#d1d9e0"/>` +
    `<rect x="46" y="348" width="168" height="10" rx="5" fill="#d1d9e0"/>` +
    text(145, 414, 'Web and mobile apps', { anchor: 'middle', size: 15, weight: 700 });
  const gateway = box(330, 225, 170, 80, 'API gateway', 'auth, rate limits');
  const upload = box(570, 120, 180, 80, 'Upload service', 'resumable uploads', {
    fill: '#ddf4ff',
  });
  const resize = box(570, 330, 180, 80, 'Image pipeline', 'resize, thumbnails', {
    fill: '#dafbe1',
  });
  const storage =
    `<path d="M800 140 v180 a70 16 0 0 0 140 0 v-180" fill="#fff8c5" stroke="${INK}" stroke-width="2"/>` +
    `<ellipse cx="870" cy="140" rx="70" ry="16" fill="#fff8c5" stroke="${INK}" stroke-width="2"/>` +
    text(870, 236, 'Object', { anchor: 'middle', size: 17, weight: 700 }) +
    text(870, 258, 'storage', { anchor: 'middle', size: 17, weight: 700 });
  const cdn = box(790, 410, 160, 70, 'CDN', 'edge cache');
  const chips =
    chip(578, 92, 'v2', '#ffd33d') +
    chip(578, 302, 'beta', '#fb8f44') +
    chip(338, 197, 'HTTPS', '#54aeff');
  const lines =
    line(262, 265, 326, 265, 'REST') +
    line(502, 250, 566, 170, 'POST') +
    line(502, 280, 566, 360, 'events', { dy: 22 }) +
    line(752, 160, 796, 180) +
    line(752, 370, 796, 300, '', {}) +
    line(870, 340, 870, 406, '', { dashed: true }) +
    line(786, 450, 262, 360, 'images', { dashed: true, dy: 26 });
  const note = text(30, 520, 'Dashed: read path. Solid: write path.', { size: 13, fill: MUTED });
  return svgDoc(
    w,
    h,
    `<defs>${arrowHead}</defs><rect width="${w}" height="${h}" fill="#ffffff"/>` +
      logo +
      title +
      client +
      gateway +
      upload +
      resize +
      storage +
      cdn +
      chips +
      lines +
      note,
  );
}

/** A line chart on white: three series, grid, axes, legend. */
function chartSvg() {
  const w = 800;
  const h = 440;
  const left = 70;
  const right = 770;
  const top = 70;
  const bottom = 370;
  const series = [
    { name: 'p50', color: '#0969da', f: (t) => 40 + 12 * Math.sin(t * 6) + t * 30 },
    { name: 'p95', color: '#bc4c00', f: (t) => 110 + 25 * Math.sin(t * 5 + 1) + t * 60 },
    { name: 'p99', color: '#1a7f37', f: (t) => 190 + 40 * Math.sin(t * 4 + 2) + t * 70 },
  ];
  const yMax = 320;
  const px = (t) => left + t * (right - left);
  const py = (v) => bottom - (v / yMax) * (bottom - top);
  let body = `<rect width="${w}" height="${h}" fill="#ffffff"/>`;
  body += text(left, 38, 'Request latency (ms)', { size: 20, weight: 700 });
  for (let v = 0; v <= 300; v += 50) {
    body += `<line x1="${left}" y1="${py(v)}" x2="${right}" y2="${py(v)}" stroke="#d1d9e0" stroke-width="1"/>`;
    body += text(left - 10, py(v) + 5, String(v), { anchor: 'end', size: 13, fill: MUTED });
  }
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  days.forEach((d, i) => {
    body += text(px(i / 6), bottom + 24, d, { anchor: 'middle', size: 13, fill: MUTED });
  });
  body += `<line x1="${left}" y1="${bottom}" x2="${right}" y2="${bottom}" stroke="${INK}" stroke-width="2"/>`;
  for (const s of series) {
    const pts = Array.from({ length: 61 }, (_, i) => `${px(i / 60)},${py(s.f(i / 60))}`).join(' ');
    body += `<polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="3" stroke-linejoin="round"/>`;
  }
  series.forEach((s, i) => {
    const x = left + i * 90;
    body += `<rect x="${x}" y="${bottom + 40}" width="22" height="6" rx="3" fill="${s.color}"/>`;
    body += text(x + 30, bottom + 48, s.name, { size: 14 });
  });
  return svgDoc(w, h, body);
}

/** A screenshot of a dark editor: already made for a dark page. */
function darkScreenshotSvg() {
  const w = 640;
  const h = 400;
  const code = [
    ['#ff7b72', 'export function ', '#d2a8ff', 'greet', '#e6edf3', '(name) {'],
    ['#ff7b72', '  return ', '#a5d6ff', '`Hello, ${name}!`', '#e6edf3', ';'],
    ['#e6edf3', '}', '', '', '', ''],
    ['', '', '', '', '', ''],
    ['#8b949e', '// usage', '', '', '', ''],
    ['#d2a8ff', 'greet', '#e6edf3', '(', '#a5d6ff', "'world');"],
  ];
  let body = `<rect width="${w}" height="${h}" fill="#161b22"/>`;
  body += `<rect width="${w}" height="40" fill="#010409"/>`;
  body += `<circle cx="22" cy="20" r="6" fill="#ff7b72"/><circle cx="42" cy="20" r="6" fill="#d29922"/><circle cx="62" cy="20" r="6" fill="#3fb950"/>`;
  body += text(96, 26, 'greet.js', { size: 14, fill: '#e6edf3', font: MONO });
  code.forEach((row, i) => {
    const y = 90 + i * 30;
    body += text(24, y, String(i + 1), { size: 15, fill: '#6e7681', font: MONO });
    const spans = [];
    for (let j = 0; j < row.length; j += 2)
      if (row[j + 1]) spans.push(`<tspan fill="${row[j]}">${escapeXml(row[j + 1])}</tspan>`);
    body += `<text x="64" y="${y}" font-family="${MONO}" font-size="15" xml:space="preserve">${spans.join('')}</text>`;
  });
  return svgDoc(w, h, body);
}

/** A vivid mark on a transparent canvas: reads on light and dark pages alike. */
function vividLogoSvg() {
  const w = 400;
  const h = 400;
  return svgDoc(
    w,
    h,
    `<circle cx="200" cy="200" r="150" fill="#1f883d"/>` +
      `<path d="M130 210 l45 45 l95 -110" fill="none" stroke="#ffffff" stroke-width="30" stroke-linecap="round" stroke-linejoin="round"/>`,
  );
}

// --- comparison figures --------------------------------------------------------

/**
 * The result of CSS `filter: invert(1) hue-rotate(180deg)`, the usual
 * one-line dark mode, computed per pixel in sRGB with the matrices of the
 * Filter Effects specification. Alpha is untouched.
 */
async function invertFilter(png) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const m = [
    [-0.574, 1.43, 0.144],
    [0.426, 0.43, 0.144],
    [0.426, 1.43, -0.856],
  ];
  for (let i = 0; i < data.length; i += 4) {
    const c = [0, 1, 2].map((k) => 1 - data[i + k] / 255);
    for (let k = 0; k < 3; k++) {
      const v = m[k][0] * c[0] + m[k][1] * c[1] + m[k][2] * c[2];
      data[i + k] = Math.round(Math.max(0, Math.min(1, v)) * 255);
    }
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
    .png()
    .toBuffer();
}

/** Panels side by side on the dark page, each with a caption underneath. */
function sideBySide(panels, { panelWidth, panelHeight, arrow = false }) {
  const pad = 40;
  const gap = arrow ? 80 : 40;
  const captionHeight = 64;
  const w = pad * 2 + panels.length * panelWidth + (panels.length - 1) * gap;
  const h = pad + panelHeight + captionHeight;
  let body = `<rect width="${w}" height="${h}" fill="${PAGE}"/>`;
  panels.forEach((p, i) => {
    const x = pad + i * (panelWidth + gap);
    body += `<image x="${x}" y="${pad}" width="${panelWidth}" height="${panelHeight}" href="${p.href}"/>`;
    body += text(x + panelWidth / 2, pad + panelHeight + 40, p.caption, {
      anchor: 'middle',
      size: 24,
      fill: CAPTION,
      weight: 700,
    });
    if (arrow && i < panels.length - 1) {
      const ax = x + panelWidth + gap / 2;
      const ay = pad + panelHeight / 2;
      body += `<path d="M${ax - 22} ${ay} h40 m-14 -14 l14 14 l-14 14" fill="none" stroke="${CAPTION}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
  });
  return svgDoc(w, h, body);
}

/** Frames of the original fading into the darkreadme variant and back. */
async function heroAnimation(originalHref, darkHref, width, height) {
  const pad = 24;
  const captionHeight = 52;
  const w = width + pad * 2;
  const h = height + pad + captionHeight;
  const frame = async (t) => {
    const body =
      `<rect width="${w}" height="${h}" fill="${PAGE}"/>` +
      `<image x="${pad}" y="${pad}" width="${width}" height="${height}" href="${originalHref}"/>` +
      `<image x="${pad}" y="${pad}" width="${width}" height="${height}" href="${darkHref}" opacity="${t}"/>` +
      text(w / 2, pad + height + 36, t < 0.5 ? 'Original' : 'darkreadme', {
        anchor: 'middle',
        size: 20,
        fill: CAPTION,
        weight: 700,
      });
    return render(svgDoc(w, h, body))
      .flatten({ background: PAGE })
      .raw()
      .toBuffer();
  };
  const steps = 6;
  const ts = [0];
  for (let i = 1; i < steps; i++) ts.push(i / steps);
  ts.push(1);
  for (let i = steps - 1; i > 0; i--) ts.push(i / steps);
  const delays = ts.map((t) => (t === 0 || t === 1 ? 1800 : 70));
  const frames = [];
  for (const t of ts) frames.push(await frame(t));
  const stacked = Buffer.concat(frames);
  return sharp(stacked, {
    raw: { width: w, height: h * frames.length, channels: 3, pageHeight: h },
  })
    .gif({ delay: delays, loop: 0, effort: 10 })
    .toBuffer();
}

// --- main ----------------------------------------------------------------------

async function expectDecision(name, png, decision, reason) {
  const c = await classifyImage(png);
  if (c.decision !== decision || c.reason !== reason)
    throw new Error(
      `${name}: expected ${decision} ${reason}, got ${c.decision} ${c.reason} (${c.detail ?? ''})`,
    );
  return c;
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const transform = createDarkTransform();
  const dark = async (png) => (await convertImage(png, transform)).data;

  const photo = await photoPixels(396, 264).jpeg({ quality: 88 }).toBuffer();
  const logo = await render(logoSvg()).png().toBuffer();
  const architecture = await render(architectureSvg(dataUri(photo, 'image/jpeg')))
    .flatten({ background: '#fff' })
    .png()
    .toBuffer();
  const chart = await render(chartSvg()).flatten({ background: '#fff' }).png().toBuffer();

  await expectDecision('logo.png', logo, 'convert', 'dark-on-transparent');
  await expectDecision('architecture.png', architecture, 'convert', 'light-background');
  await expectDecision('chart.png', chart, 'convert', 'light-background');
  await save('logo.png', logo);
  await save('architecture.png', architecture);
  await save('chart.png', chart);

  const architectureDark = await dark(architecture);
  const archHref = dataUri(architecture);
  const archDarkHref = dataUri(architectureDark);

  await save(
    'hero.png',
    await render(
      sideBySide(
        [
          { href: archHref, caption: 'Original' },
          { href: archDarkHref, caption: 'darkreadme' },
        ],
        { panelWidth: 720, panelHeight: 405, arrow: true },
      ),
    )
      .png()
      .toBuffer(),
  );

  await save('hero-animated.gif', await heroAnimation(archHref, archDarkHref, 640, 360));

  await save(
    'vs-invert.png',
    await render(
      sideBySide(
        [
          {
            href: dataUri(await invertFilter(architecture)),
            caption: 'invert(1) hue-rotate(180deg)',
          },
          { href: archDarkHref, caption: 'darkreadme' },
        ],
        { panelWidth: 720, panelHeight: 405 },
      ),
    )
      .png()
      .toBuffer(),
  );

  // What darkreadme leaves alone. The captions are the classifier's own answers.
  const skipped = [
    {
      png: await photoPixels(640, 400, 9).png().toBuffer(),
      reason: 'photo',
      caption: 'A photo',
    },
    {
      png: await render(darkScreenshotSvg()).png().toBuffer(),
      reason: 'already-dark',
      caption: 'A dark screenshot',
    },
    {
      png: await render(vividLogoSvg()).png().toBuffer(),
      reason: 'theme-neutral',
      caption: 'A logo that reads on both',
    },
  ];
  const tiles = [];
  for (const s of skipped) {
    const c = await expectDecision(s.caption, s.png, 'skip', s.reason);
    tiles.push({ ...s, verdict: `skip · ${c.reason}` });
  }
  const tw = 400;
  const th = 250;
  const pad = 40;
  const gap = 40;
  const w = pad * 2 + tiles.length * tw + (tiles.length - 1) * gap;
  const h = pad + th + 104;
  let body = `<rect width="${w}" height="${h}" fill="${PAGE}"/>`;
  for (const [i, t] of tiles.entries()) {
    const x = pad + i * (tw + gap);
    const meta = await sharp(t.png).metadata();
    const scale = Math.min(tw / meta.width, th / meta.height);
    const iw = meta.width * scale;
    const ih = meta.height * scale;
    body += `<image x="${x + (tw - iw) / 2}" y="${pad + (th - ih) / 2}" width="${iw}" height="${ih}" href="${dataUri(t.png)}"/>`;
    body += text(x + tw / 2, pad + th + 40, t.caption, {
      anchor: 'middle',
      size: 22,
      fill: CAPTION,
      weight: 700,
    });
    body += text(x + tw / 2, pad + th + 74, t.verdict, {
      anchor: 'middle',
      size: 20,
      fill: '#e3b341',
      font: MONO,
    });
  }
  await save(
    'skips.png',
    await render(svgDoc(w, h, body))
      .png()
      .toBuffer(),
  );
  console.log(`Demo images written to ${OUT}`);
}

await main();
