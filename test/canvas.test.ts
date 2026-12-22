// Ink on a transparent canvas (SPEC 4.3) through the raster pipeline. The
// places looked at follow the geometry in scripts/make-fixtures.mjs.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createBaseMapping } from '../src/color/base.js';
import { createCanvasTone } from '../src/color/canvas.js';
import { relativeLuminance8 } from '../src/color/oklab.js';
import { createDarkTransform, DEFAULT_BG, DEFAULT_FG } from '../src/color/transform.js';
import { THRESHOLDS } from '../src/classify/decide.js';
import { classifyImage } from '../src/classify/index.js';
import { convertImage } from '../src/convert.js';
import { hasCanvas, locateCanvasInk, ON_CANVAS, ON_PANEL } from '../src/raster/canvas.js';
import { measureContrastLoss, plannedPixels } from '../src/raster/guard.js';
import { measureColorOrder, unorderedPixels } from '../src/raster/order.js';
import { decodeRgba, type RgbaImage } from '../src/raster/pixels.js';
import { analyzeRegions } from '../src/raster/regions.js';
import { convertPixels, LIGHT_PAGE, transformRaster } from '../src/raster/transform.js';
import { fixture } from './helpers.js';

type Rgb = readonly [number, number, number];

const WHITE: Rgb = [255, 255, 255];
const t = createDarkTransform();
const base = createBaseMapping();
const tones = createCanvasTone(DEFAULT_BG, DEFAULT_FG)!;

const contrast = (a: readonly number[], b: readonly number[]): number => {
  const la = relativeLuminance8(a[0]!, a[1]!, a[2]!);
  const lb = relativeLuminance8(b[0]!, b[1]!, b[2]!);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
const at = (image: RgbaImage, x: number, y: number): number[] => {
  const p = (y * image.width + x) * 4;
  return [...image.data.subarray(p, p + 4)];
};
/** The default conversion of a fixture, the one with --bright-ink, and the original. */
async function variants(name: string) {
  const input = await fixture(name);
  const make = async (brightInk: boolean) =>
    decodeRgba((await transformRaster(input, t, { brightInk })).data);
  return { before: await decodeRgba(input), after: await make(false), bright: await make(true) };
}

function expectReadsOnBothPages(color: readonly number[], what: string): void {
  expect(contrast(color, DEFAULT_BG), `${what} on the dark page`).toBeGreaterThanOrEqual(4.5);
  expect(contrast(color, WHITE), `${what} on a white page`).toBeGreaterThanOrEqual(3);
}

describe('ink on a transparent canvas (fixtures)', () => {
  it('canvas-light-boxes.png: text in a box stays bright, labels and arrows read on both pages', async () => {
    const { before, after, bright } = await variants('canvas-light-boxes.png');
    // The bar under the boxes, both arrows, and their tips.
    for (const [x, y] of [
      [60, 240],
      [220, 145],
      [470, 145],
      [256, 145],
    ] as const) {
      expect(at(before, x, y)).toEqual([0, 0, 0, 255]);
      expectReadsOnBothPages(at(after, x, y), `${x},${y}`);
      expect(at(bright, x, y)).toEqual([...DEFAULT_FG, 255]);
    }
    // The boxes with everything in them are what --bright-ink makes of them.
    for (const left of [20, 270, 520]) {
      expect(at(after, left + 90, 192)).toEqual([...DEFAULT_FG, 255]);
      for (let y = 82; y < 208; y++)
        for (let x = left + 8; x < left + 172; x++)
          if (at(after, x, y).join() !== at(bright, x, y).join())
            throw new Error(`the box changed at ${x},${y}`);
    }
  });

  it('canvas-stacked-boxes.png: outlines as bright as the fills are no loss', async () => {
    const input = await fixture('canvas-stacked-boxes.png');
    const got = await classifyImage(input);
    expect(got).toMatchObject({ decision: 'convert', reason: 'dark-on-transparent' });
    expect(got.metrics?.contrast?.lostShare).toBeLessThan(0.01);
    expect(got.metrics?.lightPage?.lostShare).toBeLessThan(0.01);
    // It is the rule for outlines that says so. Without it, that is, if no
    // ink stood on the canvas, the guard would find much to complain about.
    const before = await decodeRgba(input);
    const plan = analyzeRegions(before, base);
    const { image, canvasInk } = convertPixels(before, t, base, plan);
    const loss = (ink: Uint8Array | undefined) =>
      measureContrastLoss(before, image, LIGHT_PAGE, DEFAULT_BG, plannedPixels(plan), ink)
        .lostShare;
    expect(loss(canvasInk)).toBeCloseTo(got.metrics!.contrast!.lostShare, 4);
    expect(loss(canvasInk!.map((v) => (v ? ON_PANEL : 0)))).toBeGreaterThan(0.1);
    // The fills are kept as they are, the labels on them included.
    for (let x = 60; x < 170; x++) expect(at(image, x, 92)).toEqual(at(before, x, 92));
  });

  it('canvas-dark-shapes.png: dark colors keep their hue and read on both pages', async () => {
    const { before, after } = await variants('canvas-dark-shapes.png');
    const shapes: [string, number, number, (c: number[]) => boolean][] = [
      ['brown trunk', 75, 150, ([r, g, b]) => r! > g! && g! > b!],
      ['green crown', 75, 60, ([r, g, b]) => g! > r! + 30 && g! > b! + 30],
      ['navy panel', 210, 110, ([r, g, b]) => b! > g! + 80 && g! > r!],
      ['maroon triangle', 355, 140, ([r, g, b]) => r! > g! + 80 && r! > b! + 80],
    ];
    for (const [name, x, y, hue] of shapes) {
      const color = at(after, x, y);
      expect(hue(at(before, x, y)), name).toBe(true);
      expect(hue(color), `${name}: ${color.join()}`).toBe(true);
      expectReadsOnBothPages(color, name);
    }
    // Black has no hue to keep: a neutral on the line from --bg to --fg.
    const ring = at(after, 500, 55);
    expect(Math.max(...ring.slice(0, 3)) - Math.min(...ring.slice(0, 3))).toBeLessThan(16);
    expectReadsOnBothPages(ring, 'black ring');
  });

  it('canvas-gray-steps.png: the steps stay in order, and all of them read on both pages', async () => {
    const { before, after } = await variants('canvas-gray-steps.png');
    const luminance = (image: RgbaImage, i: number) => {
      const [r, g, b] = at(image, 44 + i * 60, 80);
      return relativeLuminance8(r!, g!, b!);
    };
    for (let i = 1; i < 9; i++) {
      expect(luminance(before, i)).toBeGreaterThan(luminance(before, i - 1));
      expect(luminance(after, i), `step ${i + 1}`).toBeLessThan(luminance(after, i - 1));
    }
    for (let i = 0; i < 9; i++)
      expect(contrast(at(after, 44 + i * 60, 80), WHITE), `step ${i + 1}`).toBeGreaterThan(3);
    const got = await classifyImage(await fixture('canvas-gray-steps.png'));
    expect(got.metrics?.order).toMatchObject({ ramps: 1, scrambled: false });
  });

  it('canvas-line-over-box.png: a line that would vanish on the boxes is a loss', async () => {
    const got = await classifyImage(await fixture('canvas-line-over-box.png'));
    expect(got).toMatchObject({ decision: 'skip', reason: 'uncertain' });
    expect(got.detail).toMatch(/would lose contrast/);
    expect(got.metrics?.contrast?.lostShare).toBeGreaterThan(0.5);
    // The full foreground color shows on the boxes, on a dark page only.
    const bright = await classifyImage(await fixture('canvas-line-over-box.png'), {
      brightInk: true,
    });
    expect(bright.decision).toBe('convert');
  });

  it('leaves the panel of a window capture as version 0.1.1 made it', async () => {
    const { after, bright } = await variants('screenshot-shadow.png');
    expect(after.data.equals(bright.data)).toBe(true);
    // The pixels of the variant that 0.1.1 wrote.
    const hash = createHash('sha256').update(after.data).digest('hex');
    expect(hash).toBe('e14d1a2bbdee0e0b718c8389268c2bf371d5c0976cb812c9c59719ba526ce8ad');
  });

  it('gives an image without a transparent canvas the same bytes either way', async () => {
    for (const name of ['flowchart-white.png', 'diagram-highlight.png', 'svg-attributes.svg']) {
      const input = await fixture(name);
      const normal = await classifyImage(input, { variant: true });
      const bright = await classifyImage(input, { variant: true, brightInk: true });
      expect(normal.variant!.data.equals(bright.variant!.data), name).toBe(true);
      expect(normal.metrics?.lightPage, name).toBeUndefined();
    }
  });

  it('writes the variant that was judged', async () => {
    for (const name of [
      'canvas-light-boxes.png',
      'canvas-stacked-boxes.png',
      'svg-canvas-shared.svg',
      'svg-canvas-translucent.svg',
    ]) {
      const input = await fixture(name);
      const judged = await classifyImage(input, { variant: true });
      expect(judged.variant!.data.equals((await convertImage(input, t)).data), name).toBe(true);
    }
  });

  it('applies to an image that is converted against its verdict (--include)', async () => {
    const name = 'canvas-line-over-box.png';
    const { before, after } = await variants(name);
    // The loose line under the boxes.
    expect(at(before, 60, 180)).toEqual([0, 0, 0, 255]);
    expectReadsOnBothPages(at(after, 60, 180), 'the loose line');
  });
});

describe('the light page in the verdict', () => {
  it('measures what a white page shows of a variant with a transparent canvas', async () => {
    const got = await classifyImage(await fixture('logo-black-transparent.png'));
    expect(got.decision).toBe('convert');
    expect(got.metrics?.lightPage).toEqual({
      strongEdges: got.metrics?.contrast?.strongEdges,
      lostShare: 0,
    });
  });

  it('skips a variant that reads on the dark page only, and says so', async () => {
    const input = await fixture('svg-canvas-half-panel.svg');
    const got = await classifyImage(input);
    expect(got).toMatchObject({ decision: 'skip', reason: 'uncertain' });
    expect(got.detail).toMatch(/^would not read on a light page: \d+% of the text and line edges/);
    expect(got.metrics?.contrast?.lostShare).toBeLessThan(THRESHOLDS.contrastLost);
    expect(got.metrics?.lightPage?.lostShare).toBeGreaterThan(0.9);
    // --bright-ink is for readers on a dark page: no such test.
    const bright = await classifyImage(input, { brightInk: true });
    expect(bright.decision).toBe('convert');
    expect(bright.metrics?.lightPage).toBeUndefined();
  });
});

describe('locateCanvasInk', () => {
  const image = (width: number, height: number): RgbaImage => ({
    data: Buffer.alloc(width * height * 4),
    width,
    height,
  });
  const rect = (
    into: RgbaImage,
    x: number,
    y: number,
    w: number,
    h: number,
    [r, g, b]: Rgb,
    alpha = 255,
  ) => {
    for (let yy = y; yy < y + h; yy++)
      for (let xx = x; xx < x + w; xx++)
        into.data.set([r, g, b, alpha], (yy * into.width + xx) * 4);
  };
  /** Every pixel through the base mapping. */
  const mapped = (before: RgbaImage): RgbaImage => {
    const after = { ...before, data: Buffer.from(before.data) };
    for (let p = 0; p < after.data.length; p += 4)
      after.data.set(base.rgb8(before.data[p]!, before.data[p + 1]!, before.data[p + 2]!), p);
    return after;
  };
  const BLACK: Rgb = [0, 0, 0];
  const PAPER: Rgb = [240, 240, 240];
  const where = (before: RgbaImage, x: number, y: number, keep?: Uint8Array) =>
    locateCanvasInk(before, mapped(before), tones, true, keep).where[y * before.width + x];

  it('tells ink on the canvas, an outline and text in a box apart', () => {
    const scene = image(120, 60);
    rect(scene, 4, 4, 20, 4, BLACK); // a label on the canvas
    rect(scene, 40, 4, 70, 50, BLACK); // an outline...
    rect(scene, 43, 7, 64, 44, PAPER); // ...the box in it
    rect(scene, 55, 20, 30, 6, BLACK); // ...and text on that
    expect(hasCanvas(scene)).toBe(true);
    expect(where(scene, 10, 5)).toBe(ON_CANVAS);
    // Canvas outside, box inside: the outline stands on the canvas.
    expect(where(scene, 41, 30)).toBe(ON_CANVAS);
    expect(where(scene, 60, 22)).toBe(ON_PANEL);
    // Paper became dark: that is not ink.
    expect(where(scene, 50, 12)).toBe(0);
    // A kept region is not touched, on the canvas or not.
    expect(where(scene, 10, 5, new Uint8Array(120 * 60).fill(1))).toBe(0);
  });

  it('decides per connected piece: text that touches the outline goes with it', () => {
    const scene = image(120, 60);
    rect(scene, 40, 4, 70, 50, BLACK);
    rect(scene, 43, 7, 64, 44, PAPER);
    rect(scene, 43, 20, 30, 6, BLACK);
    expect(where(scene, 60, 22)).toBe(ON_CANVAS);
  });

  it('does not take a stray transparent pixel for the canvas', () => {
    const scene = image(120, 60);
    rect(scene, 0, 0, 120, 60, PAPER);
    rect(scene, 10, 10, 100, 30, BLACK);
    rect(scene, 60, 9, 1, 1, BLACK, 0);
    // One of about 250 outline pixels borders it.
    expect(where(scene, 60, 20)).toBe(ON_PANEL);
  });

  it('takes a translucent panel for a panel, and what is nearly transparent for the canvas', () => {
    const scene = (alpha: number) => {
      const made = image(120, 60);
      rect(made, 5, 5, 110, 50, PAPER, alpha);
      rect(made, 30, 20, 40, 8, BLACK);
      return where(made, 40, 24);
    };
    expect(scene(217)).toBe(ON_PANEL);
    expect(scene(10)).toBe(ON_CANVAS);
  });

  it('gives translucent ink the color of opaque ink, and leaves its alpha', () => {
    const scene = image(60, 60);
    rect(scene, 5, 5, 40, 10, BLACK, 128);
    rect(scene, 5, 30, 40, 10, BLACK);
    const { image: after } = convertPixels(scene, t, base, analyzeRegions(scene, base));
    expect(at(after, 20, 10)).toEqual([...at(after, 20, 35).slice(0, 3), 128]);
    expectReadsOnBothPages(at(after, 20, 35), 'opaque ink');
  });
});

describe('convertPixels: the order guard looks at the final tones', () => {
  it('measures the scale after the ink was evened', async () => {
    const before = await decodeRgba(await fixture('canvas-gray-steps.png'));
    const plan = analyzeRegions(before, base);
    const made = convertPixels(before, t, base, plan);
    expect(made.engine).toBe('selective');
    expect(made.canvasInk).toBeDefined();
    expect(made.order.ramps).toBeGreaterThan(0);
    expect(made.order).toEqual(
      measureColorOrder(before, made.image, LIGHT_PAGE, base.bg, unorderedPixels(plan)),
    );
  });
});
