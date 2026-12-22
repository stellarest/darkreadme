import { describe, expect, it } from 'vitest';
import { createBaseMapping } from '../src/color/base.js';
import { ON_CANVAS, ON_PANEL } from '../src/raster/canvas.js';
import { GUARD, measureContrastLoss, plannedPixels } from '../src/raster/guard.js';
import type { RgbaImage } from '../src/raster/pixels.js';
import { analyzeRegions } from '../src/raster/regions.js';
import { transformPixelsSelective } from '../src/raster/transform.js';

type Rgb = readonly [number, number, number];

const WHITE: Rgb = [255, 255, 255];
const INK: Rgb = [20, 20, 20];
const base = createBaseMapping();
const PAGE = base.bg;

function canvas(width: number, height: number, color: Rgb | null = WHITE): RgbaImage {
  const data = Buffer.alloc(width * height * 4);
  if (color) {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = color[0];
      data[i + 1] = color[1];
      data[i + 2] = color[2];
      data[i + 3] = 255;
    }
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
      image.data[p + 3] = 255;
    }
  }
}

/** Rows of short dashes: a stand-in for lines of text. */
function text(image: RgbaImage, x: number, y: number, rows: number, color: Rgb): void {
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < 12; k++) rect(image, x + k * 8, y + r * 10, 5, 3, color);
  }
}

const clone = (image: RgbaImage): RgbaImage => ({ ...image, data: Buffer.from(image.data) });

describe('contrast guard', () => {
  it('finds nothing lost when ink and paper swap', () => {
    const before = canvas(160, 100);
    text(before, 20, 20, 5, INK);
    const after = canvas(160, 100, PAGE);
    text(after, 20, 20, 5, base.fg);
    const loss = measureContrastLoss(before, after, WHITE, PAGE);
    expect(loss.strongEdges).toBeGreaterThan(GUARD.minEdges);
    expect(loss.lostEdges).toBe(0);
    expect(loss.lostShare).toBe(0);
  });

  it('counts text that is as dark as the page in the variant', () => {
    const before = canvas(160, 100);
    text(before, 20, 20, 5, INK);
    const after = canvas(160, 100, PAGE);
    // Three of the five rows came out light; two stayed dark ink.
    text(after, 20, 20, 3, base.fg);
    text(after, 20, 50, 2, INK);
    const loss = measureContrastLoss(before, after, WHITE, PAGE);
    expect(loss.lostShare).toBeGreaterThan(0.35);
    expect(loss.lostShare).toBeLessThan(0.45);
  });

  it('counts an edge whose two sides both turned light', () => {
    const before = canvas(160, 100);
    rect(before, 20, 20, 120, 60, INK);
    // White label on a dark box.
    text(before, 30, 30, 4, WHITE);
    const after = canvas(160, 100, PAGE);
    rect(after, 20, 20, 120, 60, base.fg);
    text(after, 30, 30, 4, [235, 240, 245]);
    const loss = measureContrastLoss(before, after, WHITE, PAGE);
    expect(loss.lostShare).toBeGreaterThan(0.5);
  });

  it('accepts an edge that moved by no more than the reach', () => {
    const before = canvas(160, 100);
    rect(before, 20, 20, 120, 40, INK);
    const moved = (by: number) => {
      const after = canvas(160, 100, PAGE);
      rect(after, 20 + by, 20 + by, 120, 40, base.fg);
      return measureContrastLoss(before, after, WHITE, PAGE).lostShare;
    };
    expect(moved(GUARD.reach)).toBe(0);
    expect(moved(GUARD.reach + 4)).toBeGreaterThan(0.5);
  });

  it('does not count edges of ignored pixels', () => {
    const before = canvas(160, 100);
    text(before, 20, 20, 5, INK);
    const after = canvas(160, 100, PAGE);
    text(after, 20, 20, 3, base.fg);
    const ignore = new Uint8Array(160 * 100);
    // The rows that vanished are, say, a suppressed shadow.
    for (let y = 48; y < 72; y++) ignore.fill(1, y * 160, (y + 1) * 160);
    const loss = measureContrastLoss(before, after, WHITE, PAGE, ignore);
    expect(loss.strongEdges).toBeGreaterThan(GUARD.minEdges);
    expect(loss.lostShare).toBe(0);
  });

  it('says nothing about an image with hardly any strong edge', () => {
    const before = canvas(160, 100);
    rect(before, 20, 20, 4, 4, INK);
    const after = canvas(160, 100, PAGE);
    const loss = measureContrastLoss(before, after, WHITE, PAGE);
    expect(loss.strongEdges).toBeLessThan(GUARD.minEdges);
    expect(loss.lostEdges).toBe(loss.strongEdges);
    expect(loss.lostShare).toBe(0);
  });

  it('sees transparent pixels as the page behind them', () => {
    // Dark ink on a transparent canvas: strong on the light page...
    const before = canvas(160, 100, null);
    text(before, 20, 20, 5, INK);
    // ...and gone on the dark page when it is left as it is.
    const unchanged = measureContrastLoss(before, clone(before), WHITE, PAGE);
    expect(unchanged.strongEdges).toBeGreaterThan(GUARD.minEdges);
    expect(unchanged.lostShare).toBe(1);
    const after = canvas(160, 100, null);
    text(after, 20, 20, 5, base.fg);
    expect(measureContrastLoss(before, after, WHITE, PAGE).lostShare).toBe(0);
  });

  it('refuses images of different sizes', () => {
    expect(() => measureContrastLoss(canvas(10, 10), canvas(10, 11), WHITE, PAGE)).toThrow();
  });

  it('finds nothing lost in what the selective engine makes of a diagram', () => {
    const before = canvas(320, 200);
    text(before, 20, 20, 6, INK);
    // A vivid chip with a thick dark outline and a label: kept as it is,
    // next to an outline that turns light.
    rect(before, 180, 40, 110, 60, INK);
    rect(before, 184, 44, 102, 52, [255, 200, 40]);
    text(before, 190, 60, 2, INK);
    // A hard gray drop shadow under a white card.
    rect(before, 30, 120, 100, 50, [120, 120, 120]);
    rect(before, 26, 116, 100, 50, [250, 250, 250]);
    const after = clone(before);
    const plan = transformPixelsSelective(after, base, analyzeRegions(before, base));
    expect(plan.stats.kept).toBeGreaterThan(0);
    const loss = measureContrastLoss(before, after, WHITE, PAGE, plannedPixels(plan));
    expect(loss.strongEdges).toBeGreaterThan(GUARD.minEdges);
    expect(loss.lostShare).toBeLessThan(0.01);
  });
});

describe('contrast guard: ink on a transparent canvas', () => {
  /** A fill of the brightness that black ink has as ink on the canvas. */
  const FILL: Rgb = [0x2e, 0xa0, 0x43];
  const TONE: Rgb = [143, 148, 154];

  /**
   * A scene twice: with black ink, and with the ink in its canvas tone. The
   * boxes are kept regions, as vivid fills are.
   */
  function scene(draw: (fill: Pen, ink: Pen) => void) {
    const before = canvas(240, 160, null);
    const after = canvas(240, 160, null);
    const kept = new Uint8Array(240 * 160);
    const ink = new Uint8Array(240 * 160);
    const mark = (mask: Uint8Array, [x, y, w, h]: Area, value: number) => {
      for (let yy = y; yy < y + h; yy++) mask.fill(value, yy * 240 + x, yy * 240 + x + w);
    };
    draw(
      (...area) => {
        rect(before, ...area, FILL);
        rect(after, ...area, FILL);
        mark(kept, area, 1);
        mark(ink, area, 0);
      },
      (...area) => {
        rect(before, ...area, INK);
        rect(after, ...area, TONE);
        mark(kept, area, 0);
        mark(ink, area, ON_CANVAS);
      },
    );
    return (page: Rgb, mask: Uint8Array = ink) =>
      measureContrastLoss(before, after, WHITE, page, kept, mask).lostShare;
  }
  type Area = [x: number, y: number, w: number, h: number];
  type Pen = (...area: Area) => void;

  it('accepts an outline in the tone of the box it surrounds', () => {
    const lost = scene((fill, ink) => {
      ink(40, 40, 120, 60);
      fill(44, 44, 112, 52);
    });
    for (const page of [PAGE, WHITE]) expect(lost(page)).toBe(0);
  });

  it('accepts the outlines of boxes stacked behind each other', () => {
    const lost = scene((fill, ink) => {
      for (const k of [2, 1, 0]) {
        ink(40 + k * 10, 40 - k * 10, 120, 60);
        fill(44 + k * 10, 44 - k * 10, 112, 52);
      }
    });
    for (const page of [PAGE, WHITE]) expect(lost(page)).toBeLessThan(0.01);
  });

  it('counts a line that crosses a box and is gone on it', () => {
    const lost = scene((fill, ink) => {
      fill(40, 30, 160, 90);
      ink(10, 70, 220, 4);
    });
    for (const page of [PAGE, WHITE]) expect(lost(page)).toBeGreaterThan(0.5);
  });

  it('counts the crossing line when the box has an outline, too', () => {
    const lost = scene((fill, ink) => {
      ink(40, 30, 160, 90);
      fill(44, 34, 152, 82);
      ink(10, 70, 220, 4);
    });
    for (const page of [PAGE, WHITE]) {
      expect(lost(page)).toBeGreaterThan(0.15);
      expect(lost(page)).toBeLessThan(0.5);
    }
  });

  it('counts text that touches the outline and runs into the box', () => {
    const lost = scene((fill, ink) => {
      ink(40, 30, 160, 90);
      fill(44, 34, 152, 82);
      for (let k = 0; k < 5; k++) ink(44, 48 + k * 12, 130, 3);
    });
    for (const page of [PAGE, WHITE]) expect(lost(page)).toBeGreaterThan(0.3);
  });

  it('excuses ink on the canvas only, not ink on a panel that got the same tone', () => {
    let mask = new Uint8Array(0);
    const lost = scene((fill, ink) => {
      ink(40, 40, 120, 60);
      fill(44, 44, 112, 52);
      mask = new Uint8Array(240 * 160);
      for (let y = 40; y < 100; y++) mask.fill(ON_PANEL, y * 240 + 40, y * 240 + 160);
      for (let y = 44; y < 96; y++) mask.fill(0, y * 240 + 44, y * 240 + 156);
    });
    // The inner half of the outline's edges: a bit less than half of them.
    expect(lost(PAGE, mask)).toBeGreaterThan(0.4);
  });
});
