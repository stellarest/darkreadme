// Figures on a transparent canvas (SPEC 4.3, "Kept regions", 3): what is one,
// then rasters, SVGs and verdicts. The places looked at follow the geometry in
// scripts/make-fixtures.mjs.
import { describe, expect, it } from 'vitest';
import { createBaseMapping } from '../src/color/base.js';
import { relativeLuminance8 } from '../src/color/oklab.js';
import { createDarkTransform, DEFAULT_BG } from '../src/color/transform.js';
import { classifyImage } from '../src/classify/index.js';
import { FIGURE, findFigures } from '../src/raster/figures.js';
import { decodeRgba, type RgbaImage } from '../src/raster/pixels.js';
import { analyzeRegions } from '../src/raster/regions.js';
import { transformRaster, type ConversionOptions } from '../src/raster/transform.js';
import { convertSvg } from '../src/svg/selective.js';
import { fixture, fixtureText } from './helpers.js';

type Rgb = readonly [number, number, number];
type Rect = readonly [x: number, y: number, w: number, h: number];

const t = createDarkTransform();
const base = createBaseMapping();

const onDark = (c: readonly number[]): number =>
  (relativeLuminance8(c[0]!, c[1]!, c[2]!) + 0.05) / (relativeLuminance8(...DEFAULT_BG) + 0.05);
const at = (image: RgbaImage, x: number, y: number): number[] => {
  const p = (y * image.width + x) * 4;
  return [...image.data.subarray(p, p + 4)];
};
/** Pixels of a rectangle that show in either image and differ in any channel. */
function changed(a: RgbaImage, b: RgbaImage, [x0, y0, w, h]: Rect): number {
  let count = 0;
  for (let y = y0; y < y0 + h; y++)
    for (let x = x0; x < x0 + w; x++) {
      const [before, after] = [at(a, x, y), at(b, x, y)];
      if ((before[3] || after[3]) && before.join() !== after.join()) count++;
    }
  return count;
}

const BLACK: Rgb = [0, 0, 0];
const CREAM: Rgb = [210, 180, 140];
const TEAL: Rgb = [20, 184, 166];
const GOLD: Rgb = [251, 191, 36];
const NAVY: Rgb = [20, 26, 60];

const canvas = (width: number, height: number): RgbaImage => ({
  data: Buffer.alloc(width * height * 4),
  width,
  height,
});
/** Fill where `inside` says so. */
function paint(
  image: RgbaImage,
  color: Rgb | ((x: number, y: number) => Rgb),
  inside: (x: number, y: number) => boolean,
): void {
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++) {
      if (!inside(x, y)) continue;
      const c = typeof color === 'function' ? color(x, y) : color;
      image.data.set([...c, 255], (y * image.width + x) * 4);
    }
}
const rect =
  (x0: number, y0: number, w: number, h: number) =>
  (x: number, y: number): boolean =>
    x >= x0 && x < x0 + w && y >= y0 && y < y0 + h;
const disc =
  (cx: number, cy: number, r: number) =>
  (x: number, y: number): boolean =>
    Math.hypot(x - cx, y - cy) <= r;

/** Which of the points lie in a figure. */
const figuresAt = (image: RgbaImage, ...points: [number, number][]): number[] => {
  const mask = findFigures(image, DEFAULT_BG);
  return points.map(([x, y]) => mask?.[y * image.width + x] ?? 0);
};

/** A round face with a black outline, eyes and a mouth. */
function face(image: RgbaImage, cx: number, cy: number, r: number, body: Rgb = CREAM): void {
  paint(image, BLACK, disc(cx, cy, r));
  paint(image, body, disc(cx, cy, r - 3));
  for (const side of [-1, 1]) {
    paint(image, [255, 255, 255], disc(cx + side * r * 0.35, cy - r * 0.2, r * 0.22));
    paint(image, BLACK, disc(cx + side * r * 0.35, cy - r * 0.2, r * 0.1));
  }
  paint(image, BLACK, rect(cx - r * 0.3, cy + r * 0.35, r * 0.6, r * 0.12));
}

describe('findFigures', () => {
  it('finds a face with its outline, eyes and mouth, and no text next to it', () => {
    const image = canvas(200, 100);
    face(image, 50, 50, 40);
    paint(image, BLACK, rect(110, 40, 70, 20));
    // The outline, the body, a pupil, the canvas, the text.
    expect(figuresAt(image, [50, 11], [50, 60], [36, 42], [100, 50], [130, 50])).toEqual([
      1, 1, 1, 0, 0,
    ]);
  });

  it('needs a transparent canvas', () => {
    const image = canvas(100, 100);
    paint(image, [255, 255, 255], () => true);
    face(image, 50, 50, 40);
    expect(findFigures(image, DEFAULT_BG)).toBeNull();
  });

  it('needs several tones: a disc in one color is a letter, noise or not', () => {
    const image = canvas(100, 100);
    paint(image, [107, 143, 201], disc(50, 50, 40));
    expect(findFigures(image, DEFAULT_BG)).toBeNull();
    // Hundreds of pixel values, all of them close to each other.
    const noise = (x: number, y: number) => ((x * 7919 + y * 104729) % 25) - 12;
    paint(
      image,
      (x, y) => [107 + noise(x, y), 143 + noise(y, x), 201 + noise(x + y, x)],
      disc(50, 50, 40),
    );
    expect(findFigures(image, DEFAULT_BG)).toBeNull();
  });

  it('takes a gradient with ends far apart for several tones, a slight one for one', () => {
    const image = canvas(100, 100);
    const between = (a: Rgb, b: Rgb) => (x: number) =>
      a.map((v, c) => Math.round(v + ((b[c]! - v) * (x - 10)) / 80)) as unknown as Rgb;
    paint(image, between([249, 115, 22], [250, 204, 21]), disc(50, 50, 40));
    expect(figuresAt(image, [50, 50])).toEqual([1]);
    paint(image, between([100, 140, 200], [112, 152, 212]), disc(50, 50, 40));
    expect(findFigures(image, DEFAULT_BG)).toBeNull();
  });

  it('needs to read on the dark page: half of its area, and nearly all of its edges', () => {
    // Mostly black: a dark body with light eyes.
    const dark = canvas(100, 100);
    face(dark, 50, 50, 40, [30, 30, 34]);
    expect(findFigures(dark, DEFAULT_BG)).toBeNull();
    // A shield whose upper third is gone on the dark page.
    const shield = canvas(100, 100);
    paint(shield, TEAL, rect(20, 10, 60, 80));
    paint(shield, GOLD, rect(50, 10, 30, 80));
    expect(figuresAt(shield, [30, 50])).toEqual([1]);
    paint(shield, NAVY, rect(20, 10, 60, 27));
    expect(findFigures(shield, DEFAULT_BG)).toBeNull();
  });

  it('is not a light panel with content', () => {
    const image = canvas(200, 120);
    paint(image, [250, 250, 250], rect(10, 10, 180, 100));
    paint(image, TEAL, rect(20, 20, 60, 60));
    paint(image, BLACK, rect(100, 30, 70, 10));
    expect(findFigures(image, DEFAULT_BG)).toBeNull();
  });

  /** A box in two vivid colors, 140 by 100 at (10, 10): a figure as it is. */
  const twoTone = (): RgbaImage => {
    const image = canvas(160, 120);
    paint(image, TEAL, rect(10, 10, 140, 100));
    paint(image, GOLD, rect(60, 30, 50, 40));
    return image;
  };

  it('is not a box with a light ground along its rim, however small the ground', () => {
    // White paper in a corner: along the bottom and most of the left side.
    const paper = twoTone();
    expect(figuresAt(paper, [20, 20])).toEqual([1]);
    paint(paper, [255, 255, 255], (x, y) => rect(10, 50, 140, 60)(x, y) && y - 50 > (x - 10) * 0.4);
    expect(findFigures(paper, DEFAULT_BG)).toBeNull();
    // Much less than half of it is light, so it is not the light rule.
    let light = 0;
    for (let y = 10; y < 110; y++)
      for (let x = 10; x < 150; x++) if (at(paper, x, y)[0] === 255) light++;
    expect(light / (140 * 100)).toBeLessThan(0.35);

    // White around large contents, in a thin dark frame.
    const framed = canvas(160, 120);
    paint(framed, NAVY, rect(10, 10, 140, 100));
    paint(framed, [255, 255, 255], rect(12, 12, 136, 96));
    paint(framed, TEAL, rect(28, 26, 52, 68));
    paint(framed, GOLD, rect(82, 26, 50, 68));
    expect(findFigures(framed, DEFAULT_BG)).toBeNull();

    // A pale yellow ground, darker than what counts as light by itself.
    const pale = canvas(160, 120);
    paint(pale, [238, 238, FIGURE.light - 4], rect(10, 10, 140, 100));
    paint(pale, TEAL, rect(24, 24, 112, 50));
    expect(findFigures(pale, DEFAULT_BG)).toBeNull();
  });

  it('may have a light belly that is cut off at one side: that is no ground', () => {
    const image = twoTone();
    paint(image, [255, 255, 255], rect(30, 72, 100, 38));
    expect(figuresAt(image, [20, 20], [80, 100])).toEqual([1, 1]);
    // Along a second side it is one.
    paint(image, [255, 255, 255], rect(10, 40, 20, 70));
    expect(findFigures(image, DEFAULT_BG)).toBeNull();
  });

  it('may have light shapes inside that do not reach the rim', () => {
    const image = twoTone();
    paint(image, [255, 255, 255], rect(20, 20, 120, 40));
    expect(figuresAt(image, [12, 12], [80, 25])).toEqual([1, 1]);
  });

  it('may have a light outline like a sticker: it follows every side, but has no inside', () => {
    for (const scale of [1, 3]) {
      const image = canvas(160 * scale, 120 * scale);
      const scaled = (x: number, y: number, w: number, h: number) =>
        rect(x * scale, y * scale, w * scale, h * scale);
      paint(image, [255, 255, 255], scaled(10, 10, 140, 100));
      paint(image, TEAL, scaled(16, 16, 128, 88));
      paint(image, GOLD, scaled(60, 40, 40, 30));
      expect(figuresAt(image, [11 * scale, 11 * scale], [20 * scale, 20 * scale])).toEqual([1, 1]);
    }
  });

  it('may sit on something light: together they are no box', () => {
    // A bird on a white drive: the white lies along the bottom, both sides, and inside.
    const image = canvas(160, 130);
    paint(image, [255, 255, 255], rect(10, 60, 140, 60));
    paint(image, TEAL, rect(30, 72, 104, 36));
    expect(findFigures(image, DEFAULT_BG)).toBeNull();
    paint(image, GOLD, rect(60, 10, 40, 50));
    paint(image, TEAL, rect(66, 24, 28, 36));
    expect(figuresAt(image, [12, 62], [62, 12])).toEqual([1, 1]);
  });

  it('is one body: boxes joined by dark arrows are a diagram, however few the arrows', () => {
    const image = canvas(320, 120);
    const box = (x: number, fill: Rgb) => {
      paint(image, BLACK, rect(x, 10, 120, 100));
      paint(image, fill, rect(x + 2, 12, 116, 96));
      paint(image, CREAM, rect(x + 2, 12, 116, 30));
    };
    box(10, TEAL);
    box(190, GOLD);
    const separate = figuresAt(image, [60, 50], [250, 50]);
    paint(image, BLACK, rect(130, 58, 60, 4));
    expect(figuresAt(image, [60, 50], [250, 50])).toEqual([0, 0]);
    expect(separate).toEqual([1, 1]);
  });

  it('does not keep one box of a diagram while the others change', () => {
    const image = canvas(320, 260);
    const box = (x: number, y: number, fill: Rgb) => {
      paint(image, BLACK, rect(x, y, 120, 100));
      paint(image, fill, rect(x + 2, y + 2, 116, 96));
      paint(image, CREAM, rect(x + 2, y + 2, 116, 30));
    };
    box(10, 10, TEAL);
    box(190, 10, GOLD);
    paint(image, BLACK, rect(130, 58, 60, 4));
    box(10, 150, TEAL);
    expect(figuresAt(image, [60, 200])).toEqual([0]);
    // By itself it is a figure.
    for (let y = 0; y < 130; y++) image.data.fill(0, y * 320 * 4, (y + 1) * 320 * 4);
    expect(figuresAt(image, [60, 200])).toEqual([1]);
  });

  it('does not keep one letter of a word while its neighbors change', () => {
    const image = canvas(260, 80);
    // Four letters in one color; the second has a gold dot in it.
    for (const x of [10, 70, 130, 190]) paint(image, TEAL, rect(x, 15, 50, 50));
    paint(image, GOLD, rect(82, 27, 26, 26));
    expect(findFigures(image, DEFAULT_BG)).toBeNull();
    // Far from any other it is a mark.
    const alone = canvas(260, 80);
    paint(alone, TEAL, rect(70, 15, 50, 50));
    paint(alone, GOLD, rect(82, 27, 26, 26));
    expect(figuresAt(alone, [75, 20])).toEqual([1]);
  });

  it('ignores specks', () => {
    const image = canvas(60, 60);
    paint(image, TEAL, rect(10, 10, 14, 7));
    paint(image, GOLD, rect(10, 17, 14, 7));
    expect(14 * 14).toBeLessThan(FIGURE.area);
    expect(findFigures(image, DEFAULT_BG)).toBeNull();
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
const MASCOT: Rect = [0, 0, 180, 210];
const settings: [string, ConversionOptions][] = [
  ['', {}],
  [' with --bright-ink', { brightInk: true }],
];

describe.each(settings)('figures on a transparent canvas (fixtures)%s', (_label, options) => {
  it('canvas-mascot.png: the bear stays to the last pixel, the word next to it is lightened', async () => {
    const { before, after } = await convert('canvas-mascot.png', options);
    expect(changed(before, after, MASCOT)).toBe(0);
    let word = 0;
    for (let y = 80; y < 145; y++)
      for (let x = 185; x < 460; x++) {
        if (at(before, x, y).join() !== '0,0,0,255') continue;
        word++;
        const contrast = onDark(at(after, x, y));
        expect(contrast).toBeGreaterThan(4.5);
        if (!options.brightInk) expect(contrast).toBeLessThan(6.5);
      }
    expect(word).toBeGreaterThan(1000);
  });

  it('canvas-emblem.png: the emblem keeps the blue that it shares with the word', async () => {
    const { before, after } = await convert('canvas-emblem.png', options);
    expect(changed(before, after, [0, 0, 135, 170])).toBe(0);
    expect(at(after, 70, 35)).toEqual([30, 64, 175, 255]);
    // The stem of the H.
    const stem = Array.from({ length: 20 }, (_, i) => [148 + i, 85] as const).filter(
      ([x, y]) => at(before, x, y).join() === '30,64,175,255',
    );
    expect(stem.length).toBeGreaterThan(3);
    for (const [x, y] of stem) expect(onDark(at(after, x, y))).toBeGreaterThan(4);
  });

  it('canvas-gradient-mark.png: the gradient stays, the dark letters are lightened', async () => {
    const { before, after } = await convert('canvas-gradient-mark.png', options);
    expect(changed(before, after, [0, 0, 145, 145])).toBe(0);
    expect(at(before, 170, 70)).toEqual([31, 41, 55, 255]);
    expect(onDark(at(after, 170, 70))).toBeGreaterThan(4.5);
  });

  it('svg-canvas-mascot.svg: a class that paints the bear and the text is split', async () => {
    const source = await fixtureText('svg-canvas-mascot.svg');
    const result = await convertSvg(source, t, options);
    expect(result.engine).toMatchObject({ engine: 'selective' });
    expect(result.engine.conflict).toBeUndefined();
    const before = await decodeRgba(Buffer.from(source));
    const after = await decodeRgba(Buffer.from(result.svg));
    expect(changed(before, after, MASCOT)).toBe(0);
    expect(at(before, 200, 70)).toEqual([0, 0, 0, 255]);
    expect(onDark(at(after, 200, 70))).toBeGreaterThan(4.5);
    // The line in the color of the fur reads as it is: a matter of the color.
    expect(at(after, 300, 164)).toEqual([0xd2, 0xb4, 0x8c, 255]);
  });

  it('svg-canvas-gradient-mark.svg: the stops of the gradients stay as written', async () => {
    const source = await fixtureText('svg-canvas-gradient-mark.svg');
    const result = await convertSvg(source, t, options);
    for (const stop of ['#f97316', '#facc15', '#ea580c', '#fde047'])
      expect(result.svg).toContain(`stop-color="${stop}"`);
    expect(result.svg).not.toContain('#1f2937');
    const before = await decodeRgba(Buffer.from(source));
    const after = await decodeRgba(Buffer.from(result.svg));
    expect(changed(before, after, [0, 0, 145, 145])).toBe(0);
  });
});

describe.each(settings)('light panels on a transparent canvas (fixtures)%s', (_label, options) => {
  /** The panels are dark, as without the rule for figures, and `kept` is as it was. */
  async function expectDarkPanels(
    name: string,
    grounds: [number, number][],
    kept: [number, number][],
  ): Promise<void> {
    const { before, after } = await convert(name, options);
    for (const [x, y] of grounds) {
      expect(at(before, x, y)).toEqual([255, 255, 255, 255]);
      expect(onDark(at(after, x, y))).toBeLessThan(1.2);
    }
    for (const [x, y] of kept) expect(at(after, x, y)).toEqual(at(before, x, y));
    const { after: off } = await convert(name, { ...options, figures: false });
    expect(after.data.equals(off.data)).toBe(true);
  }

  it('canvas-mark-on-paper.png: the paper of the mark turns dark, the orange sheet stays', () =>
    expectDarkPanels(
      'canvas-mark-on-paper.png',
      [
        [23, 146],
        [23, 90],
        [110, 145],
      ],
      [
        [60, 40],
        [130, 100],
      ],
    ));

  it('canvas-framed-panels.png: all four panels turn dark, the icons stay', () =>
    expectDarkPanels(
      'canvas-framed-panels.png',
      [
        [88, 75],
        [328, 75],
        [180, 230],
        [420, 230],
      ],
      [
        [36, 107],
        [272, 107],
        [35, 237],
        [274, 237],
      ],
    ));

  it('canvas-cut-off-mascot.png: the animal stays to the last pixel, the signs are lightened', async () => {
    const { before, after } = await convert('canvas-cut-off-mascot.png', options);
    expect(changed(before, after, [68, 16, 124, 160])).toBe(0);
    // Its belly ends at the lower edge of the picture.
    expect(at(before, 130, 175)).toEqual([226, 237, 242, 255]);
    // The two brackets and the plus.
    for (const [x, y] of [
      [23, 97],
      [237, 97],
      [302, 97],
    ] as const) {
      expect(at(before, x, y)).toEqual([0, 0, 0, 255]);
      expect(onDark(at(after, x, y))).toBeGreaterThan(4.5);
    }
  });

  it('svg-canvas-flame-graph.svg: the pale ground turns dark, the labels read on their frames', async () => {
    const source = await fixtureText('svg-canvas-flame-graph.svg');
    const result = await convertSvg(source, t, options);
    const before = await decodeRgba(Buffer.from(source));
    const after = await decodeRgba(Buffer.from(result.svg));
    // Nothing but the last line shows the page: it is one piece on a canvas.
    expect(at(before, 300, 165)[3]).toBe(0);
    expect(at(before, 300, 160)[3]).toBe(255);
    for (const [x, y] of [
      [4, 4],
      [595, 4],
      [4, 160],
      [595, 160],
      [200, 130],
    ] as const) {
      expect(onDark(at(before, x, y))).toBeGreaterThan(12);
      expect(onDark(at(after, x, y))).toBeLessThan(2);
    }
    // The title on the ground, and a label on a yellow frame.
    expect(onDark(at(after, 300, 14))).toBeGreaterThan(10);
    const [label, frame] = [at(after, 180, 89), at(after, 300, 89)];
    expect(onDark(label) / onDark(frame)).toBeGreaterThan(3);
  });
});

describe('figures on a transparent canvas: the rest', () => {
  it('canvas-connected-boxes.png: a diagram converts as before', async () => {
    const { before, after } = await convert('canvas-connected-boxes.png');
    const { after: off } = await convert('canvas-connected-boxes.png', {
      figures: false,
      readableInk: false,
    });
    expect(after.data.equals(off.data)).toBe(true);
    // The arrow between two boxes, and an outline.
    for (const [x, y] of [
      [225, 80],
      [100, 30],
    ] as const) {
      expect(at(before, x, y)).toEqual([17, 17, 17, 255]);
      expect(onDark(at(after, x, y))).toBeGreaterThan(4.5);
    }
  });

  it('keeps the two rules apart: either works without the other', async () => {
    const mascot = await convert('canvas-mascot.png', { readableInk: false });
    expect(changed(mascot.before, mascot.after, MASCOT)).toBe(0);
    const bear = await convert('canvas-mascot.png', { figures: false });
    expect(changed(bear.before, bear.after, MASCOT)).toBeGreaterThan(1000);
    const slate = await convert('canvas-slate-red.png', { figures: false });
    expect(at(slate.after, 100, 99)).toEqual([148, 163, 184, 255]);

    const source = await fixtureText('svg-canvas-mascot.svg');
    const before = await decodeRgba(Buffer.from(source));
    const svgOf = async (options: ConversionOptions) =>
      decodeRgba(Buffer.from((await convertSvg(source, t, options)).svg));
    expect(changed(before, await svgOf({ readableInk: false }), MASCOT)).toBe(0);
    expect(changed(before, await svgOf({ figures: false }), MASCOT)).toBeGreaterThan(1000);
  });

  it('counts figures apart from vivid fills and pictures', async () => {
    const plan = analyzeRegions(await decodeRgba(await fixture('canvas-mascot.png')), base);
    expect(plan.stats.keptFigure).toBeGreaterThan(10_000);
    expect(plan.stats.pictures).toBe(0);
    const without = analyzeRegions(await decodeRgba(await fixture('canvas-mascot.png')), base, {
      figures: false,
    });
    expect(without.stats.keptFigure).toBe(0);
  });

  it('skips an image that is nothing but a figure: the variant would be a copy', async () => {
    const got = await classifyImage(await fixture('canvas-mascot-only.png'));
    expect(got).toMatchObject({ decision: 'skip', reason: 'theme-neutral' });
    expect(got.detail).toMatch(/a figure that keeps its contrast/);
    expect(got.metrics?.regions?.keptFigureShare).toBeGreaterThan(0.99);
  });

  it('converts a flame graph on a pale ground instead of taking it for a figure', async () => {
    const got = await classifyImage(await fixture('svg-canvas-flame-graph.svg'));
    expect(got).toMatchObject({ decision: 'convert', reason: 'light-background' });
  });

  it('does not count an outline that the original loses on the dark page as a loss', async () => {
    const got = await classifyImage(await fixture('canvas-mascot.png'));
    expect(got).toMatchObject({ decision: 'convert', reason: 'dark-on-transparent' });
    expect(got.metrics?.contrast?.lostShare).toBeLessThan(0.01);
    expect(got.metrics?.lightPage?.lostShare).toBeLessThan(0.01);
  });
});
