// Kept regions on the fixture files, through the whole raster pipeline
// (decode, transform, encode, decode again). The rectangles below follow the
// geometry in scripts/make-fixtures.mjs: keep the two in step.
import { describe, expect, it } from 'vitest';
import { createDarkTransform, DEFAULT_BG, srgbToLinear } from '../src/color/transform.js';
import { decodeRgba, type RgbaImage } from '../src/raster/pixels.js';
import { transformRaster, type ConversionOptions } from '../src/raster/transform.js';
import { fixture } from './helpers.js';

type Box = readonly [x: number, y: number, w: number, h: number];
type Rgb = readonly [number, number, number];

async function convert(
  name: string,
  options: ConversionOptions = {},
): Promise<{ before: RgbaImage; after: RgbaImage }> {
  const bytes = await fixture(name);
  const result = await transformRaster(bytes, createDarkTransform(), options);
  const before = await decodeRgba(bytes);
  const after = await decodeRgba(result.data);
  expect([after.width, after.height]).toEqual([before.width, before.height]);
  return { before, after };
}

const at = (image: RgbaImage, x: number, y: number): [number, number, number, number] => {
  const p = (y * image.width + x) * 4;
  return [
    image.data[p] as number,
    image.data[p + 1] as number,
    image.data[p + 2] as number,
    image.data[p + 3] as number,
  ];
};

/** Number of pixels in the box that differ in any channel, alpha included. */
function changed(before: RgbaImage, after: RgbaImage, [x, y, w, h]: Box): number {
  let count = 0;
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const p = (yy * before.width + xx) * 4;
      if (before.data.readUInt32LE(p) !== after.data.readUInt32LE(p)) count++;
    }
  }
  return count;
}

const inset = ([x, y, w, h]: Box, by: number): Box => [x + by, y + by, w - 2 * by, h - 2 * by];

const luminance = ([r, g, b]: Rgb | readonly number[]): number =>
  0.2126 * srgbToLinear((r as number) / 255) +
  0.7152 * srgbToLinear((g as number) / 255) +
  0.0722 * srgbToLinear((b as number) / 255);
const contrast = (a: Rgb | readonly number[], b: Rgb | readonly number[]): number => {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

/** The opaque pixel of the box that is darkest (or lightest) in the image. */
function extreme(image: RgbaImage, [x, y, w, h]: Box, darkest: boolean): readonly number[] {
  let best: readonly number[] | undefined;
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const c = at(image, xx, yy);
      if (c[3] < 255) continue;
      if (!best || (darkest ? luminance(c) < luminance(best) : luminance(c) > luminance(best)))
        best = c;
    }
  }
  if (!best) throw new Error('no opaque pixel in the box');
  return best;
}

const WHITE: Rgb = [255, 255, 255];

/** Ink on a transparent canvas reads on the dark page and on a white one. */
function expectReadsOnBothPages(color: readonly number[]): void {
  expect(contrast(color, DEFAULT_BG)).toBeGreaterThan(4.5);
  expect(contrast(color, WHITE)).toBeGreaterThanOrEqual(3);
}

describe('kept regions in the fixtures', () => {
  it.each(['diagram-highlight.png', 'diagram-p3.png'])(
    '%s: highlighter and vivid chips are pixel-identical, text included',
    async (name) => {
      const { before, after } = await convert(name);
      // The #ffff00 highlight behind a line of text.
      expect(changed(before, after, inset([36, 74, 330, 26], 3))).toBe(0);
      // The four vivid pills (rx 20): their middle part, label included.
      for (let i = 0; i < 4; i++)
        expect(changed(before, after, [40 + i * 145 + 22, 273, 81, 34])).toBe(0);
      // The paper is dark and the title is light.
      expect(at(after, 600, 20).slice(0, 3)).toEqual([...DEFAULT_BG]);
      expect(contrast(extreme(after, [40, 30, 200, 26], false), DEFAULT_BG)).toBeGreaterThan(7);
    },
  );

  it('diagram-boxes-transparent.png: boxes identical, connectors and loose text read on both pages', async () => {
    const { before, after } = await convert('diagram-boxes-transparent.png');
    // The four vivid boxes.
    const boxes: Box[] = [
      [40, 70, 150, 64],
      [250, 70, 150, 64],
      [250, 220, 150, 64],
      [460, 220, 150, 64],
    ];
    for (const box of boxes) expect(changed(before, after, inset(box, 4))).toBe(0);
    // The fifth (#81c784) is muted, not vivid: it goes through the base
    // mapping as a whole, fill and label. It stays readable, though with
    // less contrast than the original had (about 4.2 instead of 10.7).
    const muted = inset([460, 70, 150, 64], 4);
    expect(changed(before, after, muted)).toBe(muted[2] * muted[3]);
    const fill = at(after, 466, 76);
    expect(fill[1]).toBeGreaterThan(fill[0] + 30);
    expect(contrast(fill, extreme(after, muted, false))).toBeGreaterThan(4);
    // A connector between two boxes, and one below a box.
    for (const [x, y] of [
      [220, 102],
      [325, 180],
    ] as const) {
      expect(at(before, x, y)).toEqual([0, 0, 0, 255]);
      expectReadsOnBothPages(at(after, x, y));
      expect(at(after, x, y)[3]).toBe(255);
    }
    // With --bright-ink they take the full foreground color.
    const bright = await convert('diagram-boxes-transparent.png', { brightInk: true });
    expect(contrast(at(bright.after, 220, 102), DEFAULT_BG)).toBeGreaterThan(7);
    // The transparent canvas stays transparent.
    expect(at(after, 620, 340)[3]).toBe(0);
    // Alpha is never written.
    for (let p = 3; p < before.data.length; p += 4)
      if (before.data[p] !== after.data[p]) throw new Error(`alpha changed at ${(p - 3) / 4}`);
  });

  it('logo-mark-transparent.png: the mark and its white faces identical, the wordmark reads on both pages', async () => {
    const { before, after } = await convert('logo-mark-transparent.png');
    // The mark is 16,14 80x80 with rx 16; this box holds both white faces.
    expect(changed(before, after, [24, 22, 64, 64])).toBe(0);
    expect(at(after, 43, 54).slice(0, 3)).toEqual([255, 255, 255]);
    const word: Box = [116, 30, 170, 50];
    expect(luminance(extreme(before, word, true))).toBeLessThan(0.05);
    // The lightest and the darkest pixel of the wordmark.
    expectReadsOnBothPages(extreme(after, word, false));
    expectReadsOnBothPages(extreme(after, word, true));
    const bright = await convert('logo-mark-transparent.png', { brightInk: true });
    expect(changed(before, bright.after, [24, 22, 64, 64])).toBe(0);
    expect(contrast(extreme(bright.after, word, false), DEFAULT_BG)).toBeGreaterThan(7);
    expect(luminance(extreme(bright.after, word, true))).toBeGreaterThan(0.5);
  });

  it('figure-photo.png: the whole photo is identical, the caption is light', async () => {
    const { before, after } = await convert('figure-photo.png');
    expect(changed(before, after, [40, 64, 300, 206])).toBe(0);
    expect(at(after, 500, 300).slice(0, 3)).toEqual([...DEFAULT_BG]);
    expect(contrast(extreme(after, [40, 284, 240, 16], false), DEFAULT_BG)).toBeGreaterThan(7);
  });

  it('ui-with-photo.png: the whole photo is identical', async () => {
    const { before, after } = await convert('ui-with-photo.png');
    expect(changed(before, after, [216, 80, 300, 206])).toBe(0);
  });

  it('diagram-clipart.png: the clip art is identical, the page between its parts is dark', async () => {
    const { before, after } = await convert('diagram-clipart.png');
    expect(changed(before, after, inset([40, 90, 160, 116], 4))).toBe(0); // monitor
    expect(changed(before, after, inset([100, 206, 40, 24], 2))).toBe(0); // stand
    expect(changed(before, after, inset([70, 230, 100, 20], 3))).toBe(0); // foot
    // Beside the stand, between monitor and foot: bare paper.
    expect(at(before, 80, 218).slice(0, 3)).toEqual([255, 255, 255]);
    expect(at(after, 80, 218).slice(0, 3)).toEqual([...DEFAULT_BG]);
    expect(at(after, 160, 218).slice(0, 3)).toEqual([...DEFAULT_BG]);
    // The boxes of the diagram are converted.
    expect(at(after, 345, 135).slice(0, 3)).toEqual([...DEFAULT_BG]);
  });

  it('diagram-framed.png: a thin colored frame does not freeze what it surrounds', async () => {
    const { before, after } = await convert('diagram-framed.png');
    // Paper inside the frame, and inside a box of the flowchart.
    for (const [x, y] of [
      [320, 20],
      [20, 200],
      [600, 380],
    ] as const) {
      expect(at(before, x, y).slice(0, 3)).toEqual([255, 255, 255]);
      expect(at(after, x, y).slice(0, 3)).toEqual([...DEFAULT_BG]);
    }
    // Nearly nothing inside the frame is left as it was.
    const inner: Box = [12, 12, 616, 376];
    const same = inner[2] * inner[3] - changed(before, after, inner);
    expect(same).toBeLessThan(inner[2] * inner[3] * 0.005);
    // The frame itself is still there and still orange.
    const frame = at(after, 320, 6);
    expect(frame[0]).toBeGreaterThan(frame[2] + 80);
    expect(contrast(frame, DEFAULT_BG)).toBeGreaterThan(3);
  });

  it('shapes-holes.png: the white middle of a mark with white dots is kept, other holes are paper', async () => {
    const { before, after } = await convert('shapes-holes.png');
    // The two ring marks, with their white middles and dots: unchanged (the
    // squares lie inside the circles of radius 22 and 44).
    const marks: Box[] = [
      [47, 67, 26, 26],
      [140, 50, 60, 60],
    ];
    for (const box of marks) {
      expect(at(before, box[0] + box[2] / 2, box[1] + box[3] / 2).slice(0, 3)).toEqual([
        255, 255, 255,
      ]);
      expect(changed(before, after, box)).toBe(0);
    }
    // The counters of the two bold "O" are the page. (The small counters of
    // the "B" are mostly anti-aliased rim and pass for white content of the
    // letter, as they did before this rule: a known weakness.)
    for (const x of [355, 427]) {
      expect(at(before, x, 80).slice(0, 3)).toEqual([255, 255, 255]);
      expect(at(after, x, 80).slice(0, 3)).toEqual([...DEFAULT_BG]);
    }
    // The middle of the donut chart, of the progress ring and of the outlined
    // box is the page; the label in the box is light.
    for (const [x, y] of [
      [120, 250],
      [300, 250],
      [430, 220],
    ] as const) {
      expect(at(before, x, y).slice(0, 3)).toEqual([255, 255, 255]);
      expect(at(after, x, y).slice(0, 3)).toEqual([...DEFAULT_BG]);
    }
    expect(contrast(extreme(after, [460, 240, 80, 24], false), DEFAULT_BG)).toBeGreaterThan(7);
    // The shapes themselves keep their colors.
    for (const [x, y] of [
      [170, 50],
      [160, 230],
      [60, 290],
      [70, 210],
      [300, 188],
    ] as const)
      expect(at(after, x, y)).toEqual(at(before, x, y));
  });

  it('diagram-dark-boxes.png: dark boxes with white labels stay readable', async () => {
    const { after } = await convert('diagram-dark-boxes.png');
    for (const x of [40, 240, 440]) {
      const box: Box = [x + 10, 120, 140, 60];
      const fill = at(after, x + 12, 122);
      const label = luminance(fill) > 0.2 ? extreme(after, box, true) : extreme(after, box, false);
      expect(contrast(fill, DEFAULT_BG)).toBeGreaterThan(3);
      expect(contrast(fill, label)).toBeGreaterThan(4.5);
    }
  });

  it('lines-blue.png: pure blue is lifted until it reads on the dark page', async () => {
    const { before, after } = await convert('lines-blue.png');
    const title: Box = [40, 30, 230, 26];
    expect(contrast(extreme(before, title, true), DEFAULT_BG)).toBeLessThan(3);
    const lifted = extreme(after, title, false);
    expect(contrast(lifted, DEFAULT_BG)).toBeGreaterThan(4.5);
    // Still blue.
    expect(lifted[2]).toBeGreaterThan((lifted[0] as number) + 60);
    expect(lifted[2]).toBeGreaterThan((lifted[1] as number) + 40);
    expect(at(after, 620, 20).slice(0, 3)).toEqual([...DEFAULT_BG]);
  });

  it('chart-sequential-scale.png: the scale keeps its order, legend and plot agree', async () => {
    const { before, after } = await convert('chart-sequential-scale.png');
    // Legend: 13 bands of 20 px, deepest at the top (y 60), palest at the bottom.
    const bands = 13;
    const legend = (image: RgbaImage, k: number) => at(image, 532, 70 + 20 * (bands - 1 - k));
    for (let k = 1; k < bands; k++) {
      // The original runs from light to deep...
      expect(luminance(legend(before, k))).toBeLessThan(luminance(legend(before, k - 1)));
      // ...and the variant from dark to light, without a single step back.
      expect(luminance(legend(after, k))).toBeGreaterThan(luminance(legend(after, k - 1)));
    }
    // The palest band is close to the page, the deepest is clearly lit.
    expect(contrast(legend(after, 0), DEFAULT_BG)).toBeLessThan(1.5);
    expect(contrast(legend(after, bands - 1), DEFAULT_BG)).toBeGreaterThan(5);
    // A band of the plot has the color of the same band in the legend
    // (bands 6 and up lie inside the frame above the center).
    for (let k = 6; k < bands; k++) {
      const ry = Math.round(200 * (1 - k / bands));
      expect(at(after, 260, 190 - ry + 6)).toEqual(legend(after, k));
    }
    // Nothing of the scale is frozen: every pixel of the legend changed.
    expect(changed(before, after, [522, 62, 20, 256])).toBe(20 * 256);
  });
});

// Drop shadows: mapped like ink they would glow around their objects. The
// rectangles are places where only the shadow lies, a few pixels outside the
// outline of an object (scripts/make-fixtures.mjs: shadowDiagram, screenshotWithShadow).
describe('shadows in the fixtures', () => {
  /** The largest amount by which a pixel of the box, over the dark page, exceeds the page. */
  function aboveBackground(image: RgbaImage, [x, y, w, h]: Box): number {
    let most = -255;
    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) {
        const [r, g, b, a] = at(image, xx, yy);
        [r, g, b].forEach((v, k) => {
          const shown = Math.round(
            ((v as number) * a + (DEFAULT_BG[k] as number) * (255 - a)) / 255,
          );
          most = Math.max(most, shown - (DEFAULT_BG[k] as number));
        });
      }
    }
    return most;
  }
  /** The darkest value of the box in the original, over white. */
  function darkest(image: RgbaImage, [x, y, w, h]: Box): number {
    let least = 255;
    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) {
        const [r, , , a] = at(image, xx, yy);
        least = Math.min(least, Math.round((r * a + 255 * (255 - a)) / 255));
      }
    }
    return least;
  }

  // Below the two rounded boxes, below the gradient box on both sides of the
  // arrow that leaves it, and below the ellipse.
  const ON_PAPER: Box[] = [
    [70, 135, 90, 12],
    [70, 305, 90, 12],
    [410, 135, 40, 12],
    [485, 135, 35, 12],
    [445, 316, 40, 10],
  ];

  it.each(['diagram-shadow.png', 'diagram-shadow-noisy.png'])(
    '%s: the place of a shadow is not lighter than the background',
    async (name) => {
      const { before, after } = await convert(name);
      for (const box of ON_PAPER) {
        // There is a shadow there: clearly darker than the paper.
        expect(darkest(before, box), `${name} ${box.join(',')}`).toBeLessThan(215);
        // Paper that is not quite white comes out a touch above the page; a glow is far above.
        expect(aboveBackground(after, box), `${name} ${box.join(',')}`).toBeLessThanOrEqual(4);
      }
      // The same holds where the shadow fades out, well below the boxes.
      expect(aboveBackground(after, [60, 147, 110, 14])).toBeLessThanOrEqual(4);
      expect(aboveBackground(after, [405, 147, 45, 14])).toBeLessThanOrEqual(4);
      // The outline and the label of a box are still drawn.
      expect(contrast(extreme(after, [100, 85, 40, 24], false), DEFAULT_BG)).toBeGreaterThan(7);
      expect(contrast(extreme(after, [45, 80, 10, 20], false), DEFAULT_BG)).toBeGreaterThan(4.5);
    },
  );

  it('screenshot-shadow.png: the shadow of the window stays dark on the canvas', async () => {
    const { before, after } = await convert('screenshot-shadow.png');
    // Below the window (40..600 x 30..370), where its shadow is strongest.
    const below: Box = [100, 376, 440, 16];
    expect(darkest(before, below)).toBeLessThan(215);
    expect(aboveBackground(after, below)).toBeLessThanOrEqual(0);
  });
});
