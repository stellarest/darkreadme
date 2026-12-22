// Ink on a transparent canvas that reads on the dark page as it is (SPEC 4.3):
// the color rule by itself, then in rasters and SVGs. The places looked at
// follow the geometry in scripts/make-fixtures.mjs.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createBaseMapping } from '../src/color/base.js';
import { relativeLuminance8 } from '../src/color/oklab.js';
import { createDarkTransform, DEFAULT_BG, DEFAULT_FG, type Rgb8 } from '../src/color/transform.js';
import { createInkTones, type InkOptions } from '../src/raster/canvas.js';
import { decodeRgba, type RgbaImage } from '../src/raster/pixels.js';
import { convertPixels, transformRaster, type ConversionOptions } from '../src/raster/transform.js';
import { analyzeRegions } from '../src/raster/regions.js';
import { convertSvg } from '../src/svg/selective.js';
import { fixture } from './helpers.js';

const WHITE = [255, 255, 255];
const t = createDarkTransform();
const base = createBaseMapping();

const contrast = (a: readonly number[], b: readonly number[]): number => {
  const la = relativeLuminance8(a[0]!, a[1]!, a[2]!);
  const lb = relativeLuminance8(b[0]!, b[1]!, b[2]!);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
const onDark = (c: readonly number[]) => contrast(c, DEFAULT_BG);
const at = (image: RgbaImage, x: number, y: number): number[] => {
  const p = (y * image.width + x) * 4;
  return [...image.data.subarray(p, p + 4)];
};

/** What becomes of ink on the canvas with each of the two color functions. */
const engines: [string, (options?: InkOptions) => (c: Rgb8) => number[]][] = [
  ['selective', (c: Rgb8) => base.rgb8(c[0], c[1], c[2]), true] as const,
  ['uniform', (c: Rgb8) => t.rgb8(c[0], c[1], c[2]), false] as const,
].map(([name, normal, keepsVivid]) => [
  name,
  (options = {}) => {
    const ink = createInkTones(DEFAULT_BG, DEFAULT_FG, normal, keepsVivid, options);
    return (c) => {
      const out = ink.canvas ? ink.canvas.rgb8(c, normal(c), keepsVivid) : normal(c);
      return ink.readable ? ink.readable.rgb8(c, out) : out;
    };
  },
]);
const settings: [string, InkOptions][] = [
  ['', {}],
  [' with --bright-ink', { brightInk: true }],
];

describe.each(engines)('ink that reads as it is: the color rule (%s)', (_name, create) => {
  describe.each(settings)('on the canvas%s', (_label, options) => {
    const tone = create(options);
    const before = create({ ...options, readableInk: false });

    it('does not take the contrast from a color that reads on both pages', () => {
      let checked = 0;
      for (let r = 0; r < 256; r += 15)
        for (let g = 0; g < 256; g += 15)
          for (let b = 0; b < 256; b += 15) {
            const color = [r, g, b] as const;
            if (onDark(color) < 4.5 || contrast(color, WHITE) < 2.1) continue;
            checked++;
            const got = onDark(tone(color));
            if (got < 4.3) throw new Error(`${color.join()} has ${got.toFixed(2)}:1`);
          }
      expect(checked).toBeGreaterThan(500);
    });

    it('leaves colors that do not read on the dark page to the other rules', () => {
      for (const c of [
        [0, 0, 0],
        [31, 35, 40],
        [153, 27, 27],
        [30, 64, 175],
        [90, 90, 90],
      ] as const) {
        expect(onDark(c)).toBeLessThan(4.2);
        expect(tone(c)).toEqual(before(c));
      }
    });

    it('leaves ink that is faint on white to the other rules: it stays faint', () => {
      for (const c of [
        [255, 255, 255],
        [240, 240, 240],
        [214, 214, 214],
        [219, 234, 254],
        [254, 240, 138],
      ] as const) {
        expect(contrast(c, WHITE)).toBeLessThan(1.6);
        expect(tone(c)).toEqual(before(c));
      }
    });

    it('keeps the order of the grays', () => {
      let last = Infinity;
      for (let v = 0; v < 256; v++) {
        const [r, g, b] = tone([v, v, v]);
        const luminance = relativeLuminance8(r!, g!, b!);
        expect(luminance, `gray ${v}`).toBeLessThanOrEqual(last);
        last = luminance;
      }
    });

    it('has no jumps', () => {
      // From black through a color to white, one step of 1/255 at a time.
      for (const hue of [
        [128, 128, 128],
        [100, 116, 139],
        [148, 163, 184],
        [200, 80, 60],
        [60, 160, 90],
        [90, 120, 220],
        [180, 140, 60],
      ]) {
        const line = [
          ...Array.from({ length: 256 }, (_, i) => hue.map((c) => Math.round((c * i) / 255))),
          ...Array.from({ length: 256 }, (_, i) =>
            hue.map((c) => Math.round(c + ((255 - c) * i) / 255)),
          ),
        ].map((c) => tone(c as unknown as Rgb8));
        for (let i = 1; i < line.length; i++)
          for (let c = 0; c < 3; c++)
            expect(Math.abs(line[i]![c]! - line[i - 1]![c]!), `${hue.join()} ${i}`).toBeLessThan(
              14,
            );
      }
    });
  });

  it('keeps colored ink as it is, and gray ink at about 4.5:1', () => {
    const tone = create();
    expect(tone([148, 163, 184])).toEqual([148, 163, 184]);
    expect(tone([56, 189, 100])).toEqual([56, 189, 100]);
    const gray = tone([150, 150, 150]);
    expect(onDark(gray)).toBeGreaterThan(4.3);
    expect(onDark(gray)).toBeLessThan(5);
  });
});

/** A fixture and what `options` make of it. */
async function convert(name: string, options: ConversionOptions = {}) {
  const input = await fixture(name);
  return {
    before: await decodeRgba(input),
    after: await decodeRgba((await transformRaster(input, t, options)).data),
  };
}
/** The mean color of the opaque pixels in a rectangle. */
const mean = (image: RgbaImage, x0: number, y0: number, w: number, h: number): number[] => {
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = y0; y < y0 + h; y++)
    for (let x = x0; x < x0 + w; x++) {
      const [r, g, b, a] = at(image, x, y) as [number, number, number, number];
      if (a !== 255) continue;
      sum[0]! += r;
      sum[1]! += g;
      sum[2]! += b;
      n++;
    }
  expect(n).toBeGreaterThan(0);
  return sum.map((v) => v / n);
};

describe('ink that reads as it is (fixtures)', () => {
  it('canvas-slate-red.png: slate blue stays, deep red is lightened', async () => {
    for (const brightInk of [false, true]) {
      const { before, after } = await convert('canvas-slate-red.png', { brightInk });
      // The rule under the words has the color of the second one.
      expect(at(before, 100, 99)).toEqual([148, 163, 184, 255]);
      expect(at(after, 100, 99)).toEqual([148, 163, 184, 255]);
      expect(onDark(mean(before, 20, 20, 130, 60).map(Math.round))).toBeLessThan(3);
      expect(onDark(mean(after, 20, 20, 130, 60).map(Math.round))).toBeGreaterThan(4.3);
    }
    // Version 0.1.2 took its contrast.
    const { after } = await convert('canvas-slate-red.png', { readableInk: false });
    expect(onDark(at(after, 100, 99))).toBeLessThan(3);
  });

  it('canvas-gray-ink.png: black is the lightest, middle grays read, pale lines stay pale', async () => {
    const { before, after } = await convert('canvas-gray-ink.png');
    const rows = [38, 122, 146, 167].map((y) => {
      expect(new Set(at(before, 200, y).slice(0, 3)).size).toBe(1);
      return onDark(at(after, 200, y));
    }) as [number, number, number, number];
    expect(rows[0]).toBeGreaterThan(rows[1]);
    expect(rows[1]).toBeGreaterThan(rows[2]);
    expect(rows[2]).toBeGreaterThan(rows[3]);
    for (const gray of [rows[1], rows[2]]) {
      expect(gray).toBeGreaterThan(4.3);
      expect(gray).toBeLessThan(5);
    }
    expect(rows[3]).toBeLessThan(2);
  });

  it('canvas-card-icons.png: a white card with vivid icons is as version 0.1.2 made it', async () => {
    const { after } = await convert('canvas-card-icons.png');
    const { after: off } = await convert('canvas-card-icons.png', {
      readableInk: false,
      figures: false,
    });
    expect(after.data.equals(off.data)).toBe(true);
    const hash = createHash('sha256').update(after.data).digest('hex');
    expect(hash).toBe('89f821413c7a72838044058e654e3c44aa8acc68662340a31806da2bd654c7ad');
  });

  // The mean of a letter differs a little after lossy compression.
  it.each([
    ['canvas-letters.png', 1],
    ['canvas-letters.webp', 6],
  ] as const)('%s: the letters of a word come out in one color', async (name, tolerance) => {
    const { after } = await convert(name);
    // D O T V M, twice; the first word is dark, the second reads as it is.
    for (const y of [20, 120]) {
      const letters = [
        [20, 64],
        [98, 76],
        [182, 60],
        [246, 72],
        [332, 78],
      ].map(([x, w]) => mean(after, x!, y, w!, 70));
      for (let c = 0; c < 3; c++) {
        const values = letters.map((letter) => letter[c]!);
        expect(Math.max(...values) - Math.min(...values), `channel ${c}`).toBeLessThan(tolerance);
      }
      for (const letter of letters) expect(onDark(letter.map(Math.round))).toBeGreaterThan(4.3);
    }
  });

  it('gives equal colors the same tone, whatever they are next to', () => {
    // The same two colors as small and large pieces, alone, and touching black.
    const image: RgbaImage = { data: Buffer.alloc(200 * 100 * 4), width: 200, height: 100 };
    const rect = (x: number, y: number, w: number, h: number, c: readonly number[]) => {
      for (let yy = y; yy < y + h; yy++)
        for (let xx = x; xx < x + w; xx++) image.data.set([...c, 255], (yy * 200 + xx) * 4);
    };
    const colors = [
      [148, 163, 184],
      [150, 150, 150],
    ] as const;
    colors.forEach((c, i) => {
      const y = 5 + i * 48;
      rect(5, y, 3, 3, c);
      rect(20, y, 60, 30, c);
      rect(100, y, 30, 30, [0, 0, 0]);
      rect(130, y, 30, 30, c);
      rect(170, y, 20, 2, c);
    });
    const { image: after } = convertPixels(image, t, base, analyzeRegions(image, base));
    colors.forEach((_, i) => {
      const y = 5 + i * 48;
      const tones = [6, 50, 145, 180].map((x) => at(after, x, y + 1).join());
      expect(new Set(tones).size).toBe(1);
    });
  });
});

describe('ink that reads as it is: SVG', () => {
  const svg = (body: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="0 0 400 200">${body}</svg>`;
  const words = (y: number, fill: string) =>
    [20, 110, 200, 290]
      .map((x) => `<rect x="${x}" y="${y}" width="80" height="4" fill="${fill}"/>`)
      .join('');

  it('leaves a color that reads in the markup, also with --bright-ink', async () => {
    const source = svg(words(20, '#94a3b8') + words(70, '#111827'));
    for (const brightInk of [false, true]) {
      const { svg: out, engine } = await convertSvg(source, t, { brightInk });
      expect(engine.engine).toBe('selective');
      expect(out.match(/#94a3b8/g)).toHaveLength(4);
      expect(out).not.toContain('#111827');
    }
    const { svg: off } = await convertSvg(source, t, { readableInk: false });
    expect(off).not.toContain('#94a3b8');
  });

  it('takes the usual dark tone for the same color on a panel', async () => {
    const panel = '<rect x="10" y="10" width="380" height="130" fill="#ffffff"/>';
    const source = svg(panel + words(30, '#6b7280') + words(80, '#111827') + words(160, '#6b7280'));
    const image = await decodeRgba(Buffer.from((await convertSvg(source, t)).svg));
    expect(at(image, 50, 32).slice(0, 3)).toEqual(base.rgb8(0x6b, 0x72, 0x80));
    expect(onDark(at(image, 50, 162))).toBeGreaterThan(3.9);
  });
});
