import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { decide } from '../src/classify/decide.js';
import { classifyImage } from '../src/classify/index.js';
import { createBaseMapping } from '../src/color/base.js';
import { createDarkTransform } from '../src/color/transform.js';
import { measureColorOrder, ORDER } from '../src/raster/order.js';
import { decodeRgba } from '../src/raster/pixels.js';
import type { RgbaImage } from '../src/raster/pixels.js';
import { analyzeRegions } from '../src/raster/regions.js';
import { convertPixels, transformPixels } from '../src/raster/transform.js';
import { convertSvg, SCALE_FALLBACK } from '../src/svg/selective.js';
import { fixture, FIXTURES } from './helpers.js';

type Rgb = readonly [number, number, number];
type Point = readonly [number, number];

const WHITE: Rgb = [255, 255, 255];
const DARK: Rgb = [0x0d, 0x11, 0x17];
const base = createBaseMapping();
const uniform = createDarkTransform();

const hex = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as never;

// The scales of the verification session's reproduction images (VERIFY-1, C1).
const SCALES: Record<string, string[]> = {
  blues: '#f7fbff #deebf7 #c6dbef #9ecae1 #6baed6 #4292c6 #2171b5 #08519c #08306b'.split(' '),
  greens: '#f7fcf5 #e5f5e0 #c7e9c0 #a1d99b #74c476 #41ab5d #238b45 #006d2c #00441b'.split(' '),
  ylorrd: '#ffffcc #ffeda0 #fed976 #feb24c #fd8d3c #fc4e2a #e31a1c #bd0026 #800026'.split(' '),
  viridis: '#440154 #482878 #3e4989 #31688e #26828e #1f9e89 #35b779 #6ece58 #b5de2b #fde725'.split(
    ' ',
  ),
  github: '#ebedf0 #9be9a8 #40c463 #30a14e #216e39'.split(' '),
  // White to one blue, as in the heatmap of the verification session's test application.
  blue: '#ffffff #e0ecff #c0d9ff #a1c6ff #81b3ff #62a0ff #428dff'.split(' '),
};
const BLUES = SCALES.blues!.slice(1, 7).map(hex);

function canvas(width: number, height: number, color: Rgb = WHITE): RgbaImage {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = color[0];
    data[i + 1] = color[1];
    data[i + 2] = color[2];
    data[i + 3] = 255;
  }
  return { data, width, height };
}

function rect(image: RgbaImage, x: number, y: number, w: number, h: number, color: Rgb): void {
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const p = (yy * image.width + xx) * 4;
      image.data[p] = color[0];
      image.data[p + 1] = color[1];
      image.data[p + 2] = color[2];
    }
  }
}

/** A grid of flat cells: cell (column, row) shows `colors[(column + row) % colors.length]`. */
function grid(colors: readonly Rgb[], gap: number, cell = 30, columns = 8, rows = 6): RgbaImage {
  const image = canvas(40 + columns * (cell + gap), 40 + rows * (cell + gap));
  for (let r = 0; r < rows; r++)
    for (let k = 0; k < columns; k++)
      rect(
        image,
        20 + k * (cell + gap),
        20 + r * (cell + gap),
        cell,
        cell,
        colors[(k + r) % colors.length]!,
      );
  return image;
}

/** `image` with every color replaced by what `map` makes of it. */
function recolor(image: RgbaImage, map: (color: Rgb) => Rgb): RgbaImage {
  const data = Buffer.from(image.data);
  for (let i = 0; i < data.length; i += 4) {
    const out = map([data[i]!, data[i + 1]!, data[i + 2]!]);
    data[i] = out[0];
    data[i + 1] = out[1];
    data[i + 2] = out[2];
  }
  return { ...image, data };
}

const same = (a: Rgb, b: Rgb) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
const invert = (c: Rgb): Rgb => [255 - c[0], 255 - c[1], 255 - c[2]];
/** What the selective engine did to gapped heatmaps: pale tones mapped dark, strong ones kept. */
const fold = (c: Rgb): Rgb => (c[0] + c[1] + c[2] > 520 ? [c[0] >> 3, c[1] >> 3, c[2] >> 3] : c);
const order = (before: RgbaImage, after: RgbaImage, ignore?: Uint8Array) =>
  measureColorOrder(before, after, WHITE, DARK, ignore);

/** Perceptual lightness of the pixel at a point, composited over the dark page. */
function lightnessAt(image: RgbaImage, [x, y]: Point): number {
  const p = (y * image.width + x) * 4;
  const a = image.data[p + 3]! / 255;
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const channel = (k: number) => a * lin(image.data[p + k]!) + (1 - a) * lin(DARK[k]!);
  return Math.cbrt(0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2));
}

/** +1 when the values only rise, -1 when they only fall, 0 when they do both or neither. */
function direction(values: number[], slack = 0.004): number {
  let up = false;
  let down = false;
  for (let i = 1; i < values.length; i++) {
    if (values[i]! > values[i - 1]! + slack) up = true;
    if (values[i]! < values[i - 1]! - slack) down = true;
  }
  return up === down ? 0 : up ? 1 : -1;
}

describe('measureColorOrder', () => {
  it.each([
    ['gapped', 2],
    ['flush', 0],
  ])('finds the scale of a %s heatmap and sees it folded', (_name, gap) => {
    const before = grid(BLUES, gap);
    const folded = order(before, recolor(before, fold));
    expect(folded.ramps).toBe(1);
    expect(folded.steps).toBeGreaterThanOrEqual(5);
    expect(folded.scrambled).toBe(true);
  });

  it('accepts the same order and the exactly reversed one', () => {
    const before = grid(BLUES, 2);
    const kept = order(before, before);
    expect(kept).toMatchObject({ ramps: 1, scrambled: false });
    const reversed = order(before, recolor(before, invert));
    expect(reversed).toMatchObject({ ramps: 1, scrambled: false });
    expect(reversed.steps).toBe(kept.steps);
  });

  it('catches a single step out of order', () => {
    const before = grid(BLUES, 2);
    const swapped = recolor(before, (c) =>
      same(c, BLUES[2]!) ? invert(BLUES[4]!) : same(c, BLUES[4]!) ? invert(BLUES[2]!) : invert(c),
    );
    expect(order(before, swapped).scrambled).toBe(true);
  });

  it('catches one tone of a scale shown in two ways', () => {
    const before = grid(BLUES, 2);
    const after = recolor(before, invert);
    // The cells of one tone in the left half stay as they were.
    for (let y = 0; y < before.height; y++)
      for (let x = 0; x < before.width >> 1; x++) {
        const p = (y * before.width + x) * 4;
        const c: Rgb = [before.data[p]!, before.data[p + 1]!, before.data[p + 2]!];
        if (same(c, BLUES[1]!)) before.data.copy(after.data, p, p, p + 3);
      }
    expect(order(before, after).scrambled).toBe(true);
  });

  it('does not take categorical colors for a scale', () => {
    const series = '#4e79a7 #f28e2b #e15759 #76b7b2 #59a14f #b07aa1'.split(' ').map(hex);
    const before = grid(series, 2);
    expect(order(before, recolor(before, fold))).toEqual({ ramps: 0, steps: 0, scrambled: false });
  });

  it('does not take a few pastel boxes for a scale', () => {
    const pastel = '#f8cecc #dae8fc #d5e8d4 #fff2cc #e1d5e7 #ffe6cc'.split(' ').map(hex);
    const before = grid(pastel, 12, 60, 4, 3);
    expect(order(before, recolor(before, fold)).ramps).toBe(0);
  });

  it('does not take two or three shades of one color for a scale', () => {
    const shades = ['#deebf7', '#6baed6', '#08519c'].map(hex);
    const before = grid(shades, 2);
    expect(order(before, recolor(before, fold)).ramps).toBe(0);
    expect(ORDER.tones).toBeGreaterThan(shades.length);
  });

  it('needs the tones to lie side by side', () => {
    // The same six colors as blocks far apart: a palette of unrelated things.
    const before = canvas(700, 420);
    BLUES.forEach((color, k) =>
      rect(before, 40 + (k % 3) * 220, 40 + Math.floor(k / 3) * 200, 100, 100, color),
    );
    expect(order(before, recolor(before, fold)).ramps).toBe(0);
  });

  it('leaves the ignored pixels out', () => {
    const before = grid(BLUES, 2);
    const ignore = new Uint8Array(before.width * before.height).fill(1);
    expect(order(before, recolor(before, fold), ignore).ramps).toBe(0);
  });

  it('follows a continuous gradient', () => {
    const before = canvas(420, 120);
    for (let x = 30; x < 390; x++) {
      const t = (x - 30) / 359;
      rect(before, x, 30, 1, 60, [
        Math.round(247 - 239 * t),
        Math.round(251 - 203 * t),
        Math.round(255 - 148 * t),
      ]);
    }
    const reversed = order(before, recolor(before, invert));
    expect(reversed).toMatchObject({ ramps: 1, scrambled: false });
    // The whole of it is one ramp, from the darkest tone to the lightest.
    expect(reversed.steps).toBeGreaterThanOrEqual(15);
    expect(order(before, recolor(before, fold)).scrambled).toBe(true);
  });
});

describe('order guard: the reproduction heatmaps of the verification session', () => {
  const CELL = 44;
  // The drawing of `.tmp/verify/tools/scales.mjs` and `scales-flush.mjs`.
  const draw = (stops: string[], gap: number) => {
    const n = stops.length;
    let rects = '';
    for (let r = 0; r < 4; r++)
      for (let k = 0; k < n; k++)
        rects += `<rect x="${40 + k * (CELL + gap)}" y="${30 + r * (CELL + gap)}" width="${CELL}" height="${CELL}" fill="${stops[(k + r) % n]}"/>`;
    const w = 80 + n * (CELL + gap);
    return sharp(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="260"><rect width="100%" height="100%" fill="#fff"/>${rects}` +
          `<text x="40" y="240" font-family="Helvetica" font-size="14" fill="#222">low</text>` +
          `<text x="${w - 40}" y="240" text-anchor="end" font-family="Helvetica" font-size="14" fill="#222">high</text></svg>`,
      ),
    )
      .png()
      .toBuffer();
  };
  const cases = Object.keys(SCALES).flatMap((name) => [
    [name, 'gapped', 2] as const,
    [name, 'flush', 0] as const,
  ]);

  it.each(cases)('%s, %s: skipped, or the cells keep their order', async (name, _kind, gap) => {
    const stops = SCALES[name]!;
    const got = await classifyImage(await draw(stops, gap), { variant: true });
    if (got.decision === 'skip') {
      expect(got.reason).toBe('uncertain');
      expect(got.detail).toMatch(/would scramble a color scale/);
      return;
    }
    const variant = await decodeRgba(got.variant!.data);
    // Every cell of a step looks the same, and the steps run one way.
    const steps = stops.map((_, s) => {
      const cells: number[] = [];
      for (let r = 0; r < 4; r++) {
        const k = (((s - r) % stops.length) + stops.length) % stops.length;
        cells.push(lightnessAt(variant, [40 + k * (CELL + gap) + 22, 30 + r * (CELL + gap) + 22]));
      }
      expect(Math.max(...cells) - Math.min(...cells), `${name} step ${s}`).toBeLessThan(0.01);
      return cells[0]!;
    });
    expect(direction(steps), `${name}: ${steps.map((v) => v.toFixed(3)).join(' ')}`).not.toBe(0);
  });
});

describe('order guard: fixtures', () => {
  const scales = JSON.parse(readFileSync(join(FIXTURES, 'scales.json'), 'utf8')) as Record<
    string,
    { steps: Point[][]; legend?: Point[] }
  >;

  it('covers gapped and flush heatmaps and one with a legend', () => {
    const names = Object.keys(scales);
    expect(names.filter((n) => !n.includes('flush')).length).toBeGreaterThanOrEqual(4);
    expect(names.filter((n) => n.includes('flush')).length).toBeGreaterThanOrEqual(2);
    expect(names.filter((n) => scales[n]!.legend).length).toBeGreaterThanOrEqual(1);
  });

  it.each(Object.keys(scales))('%s: the cells of the variant keep their order', async (name) => {
    const { steps, legend } = scales[name]!;
    const input = await fixture(name);
    const original = await decodeRgba(input);
    const got = await classifyImage(input, { variant: true });
    // A heatmap that is skipped would satisfy the rule too; these all convert.
    expect(got.decision).toBe('convert');
    expect(got.metrics?.order).toMatchObject({ ramps: 1, scrambled: false });
    const variant = await decodeRgba(got.variant!.data);
    const used = steps.filter((cells) => cells.length > 0);
    expect(used.length).toBeGreaterThanOrEqual(5);
    const lightness = (image: RgbaImage) =>
      used.map((cells) => {
        const values = cells.map((point) => lightnessAt(image, point));
        expect(Math.max(...values) - Math.min(...values), name).toBeLessThan(0.01);
        return values[0]!;
      });
    // The sample points are right: the original runs one way along the steps.
    expect(direction(lightness(original)), `${name}: original`).not.toBe(0);
    const after = lightness(variant);
    const cells = direction(after);
    expect(cells, `${name}: ${after.map((v) => v.toFixed(3)).join(' ')}`).not.toBe(0);
    // The steps stay apart: the scale is still readable.
    expect(Math.abs(after[after.length - 1]! - after[0]!)).toBeGreaterThan(0.2);
    if (legend) {
      // The legend says the same thing as the cells.
      const bar = legend.map((point) => lightnessAt(variant, point));
      expect(direction(bar), `${name}: legend`).toBe(cells);
    }
  });

  it('converts a scale with the uniform function, and says so', async () => {
    const got = await classifyImage(await fixture('heatmap-blues.png'));
    expect(got.metrics?.order?.fallback).toBe('uniform');
    expect(got.detail).toMatch(/color scale: lightness inverted throughout/);
  });

  it.each(['chart-categorical.png', 'diagram-pastel.png', 'logo-gradient-mark.png'])(
    '%s is not taken for a scale',
    async (name) => {
      const got = await classifyImage(await fixture(name));
      expect(got.decision).toBe('convert');
      expect(got.metrics?.order).toEqual({ ramps: 0, steps: 0, scrambled: false });
      expect(got.detail ?? '').not.toMatch(/scale/);
    },
  );

  it('keeps the gradient mark of a logo whole', async () => {
    const input = await fixture('logo-gradient-mark.png');
    const original = await decodeRgba(input);
    const got = await classifyImage(input, { variant: true });
    const variant = await decodeRgba(got.variant!.data);
    // The mark covers 16..96 x 14..94 (scripts/make-fixtures.mjs, gradientMark).
    // Every pixel of it that shows is the same; outside its rounded corners nothing shows.
    let differing = 0;
    let visible = 0;
    for (let y = 14; y < 94; y++)
      for (let x = 16; x < 96; x++) {
        const p = (y * original.width + x) * 4;
        expect(variant.data[p + 3]).toBe(original.data[p + 3]);
        if (original.data[p + 3] === 0) continue;
        visible++;
        if (original.data.compare(variant.data, p, p + 4, p, p + 4) !== 0) differing++;
      }
    expect(visible).toBeGreaterThan(5000);
    expect(differing).toBe(0);
  });

  it('still sees the continuous scales of earlier fixtures in order', async () => {
    for (const name of ['chart-sequential-scale.png', 'svg-gradient.svg']) {
      const got = await classifyImage(await fixture(name));
      expect(got.decision, name).toBe('convert');
      expect(got.metrics?.order?.ramps, name).toBeGreaterThanOrEqual(1);
      expect(got.metrics?.order, name).toMatchObject({ scrambled: false });
      expect(got.metrics?.order?.fallback, name).toBeUndefined();
    }
  });
});

describe('order guard: the engine', () => {
  it('falls back to the uniform function only when it keeps the order and nothing is a picture', async () => {
    const image = await decodeRgba(await fixture('heatmap-blues.png'));
    const plan = analyzeRegions(image, base);
    expect(plan.stats.pictures).toBe(0);
    const converted = convertPixels(image, uniform, base, plan);
    expect(converted.engine).toBe('uniform');
    expect(converted.order.scrambled).toBe(false);
    const expected = { ...image, data: Buffer.from(image.data) };
    transformPixels(expected, uniform);
    expect(converted.image.data.equals(expected.data)).toBe(true);

    // With a picture in the image the selective result stands, flagged.
    const withPicture = { ...plan, stats: { ...plan.stats, pictures: 1 } };
    const kept = convertPixels(image, uniform, base, withPicture);
    expect(kept.engine).toBe('selective');
    expect(kept.order.scrambled).toBe(true);
  });

  it('leaves an image without a scale to the selective transform', async () => {
    const image = await decodeRgba(await fixture('flowchart-white.png'));
    const converted = convertPixels(image, uniform, base, analyzeRegions(image, base));
    expect(converted.engine).toBe('selective');
    expect(converted.order).toEqual({ ramps: 0, steps: 0, scrambled: false });
  });

  it('skips an image whose scale would be scrambled', async () => {
    const got = await classifyImage(await fixture('heatmap-blues.png'));
    const skipped = decide({
      ...got.metrics!,
      order: { ramps: 1, steps: 6, scrambled: true },
    });
    expect(skipped.decision).toBe('skip');
    expect(skipped.reason).toBe('uncertain');
    expect(skipped.detail).toMatch(/would scramble a color scale/);
  });

  it('guards the scale of an SVG heatmap', async () => {
    const stops = SCALES.ylorrd!;
    let rects = '';
    for (let r = 0; r < 5; r++)
      for (let k = 0; k < 9; k++)
        rects += `<rect x="${30 + k * 46}" y="${30 + r * 46}" width="44" height="44" fill="${stops[(k + r) % 9]}"/>`;
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="474" height="290" viewBox="0 0 474 290"><rect width="474" height="290" fill="#fff"/>${rects}</svg>`;
    const converted = await convertSvg(source, uniform);
    expect(converted.order?.ramps).toBe(1);
    expect(converted.order?.scrambled).toBe(false);
    if (converted.engine.engine === 'uniform')
      expect(converted.engine.fallback).toBe(SCALE_FALLBACK);
    const got = await classifyImage(Buffer.from(source), { variant: true });
    expect(got.decision).toBe('convert');
    const variant = await decodeRgba(await sharp(got.variant!.data).png().toBuffer());
    const scale = variant.width / 474;
    const steps = stops.map((_, k) =>
      lightnessAt(variant, [Math.round((30 + k * 46 + 22) * scale), Math.round(52 * scale)]),
    );
    expect(direction(steps), steps.map((v) => v.toFixed(3)).join(' ')).not.toBe(0);
  });
});
