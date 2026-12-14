import { describe, expect, it } from 'vitest';
import { createBaseMapping, liftHue, LIFT_KNEE } from '../src/color/base.js';
import {
  contrastRatio,
  relativeLuminance8,
  srgb8ToOklab,
  srgbToOklab,
} from '../src/color/oklab.js';
import { createDarkTransform, DEFAULT_BG, DEFAULT_FG } from '../src/color/transform.js';
import { decodeRgba } from '../src/raster/pixels.js';
import { fixture } from './helpers.js';

const GRID = [0, 17, 34, 51, 68, 85, 102, 119, 136, 153, 170, 187, 204, 221, 238, 255];
const base = createBaseMapping();
const bgLuminance = relativeLuminance8(...DEFAULT_BG);
const fgLuminance = relativeLuminance8(...DEFAULT_FG);
const luminance = (c: readonly number[]) =>
  relativeLuminance8(c[0] as number, c[1] as number, c[2] as number);

describe('base mapping: anchors', () => {
  it('maps pure white exactly to the background and pure black exactly to the foreground', () => {
    expect(base.rgb8(255, 255, 255)).toEqual([...DEFAULT_BG]);
    expect(base.rgb8(0, 0, 0)).toEqual([...DEFAULT_FG]);
  });

  it('honors custom background and foreground exactly', () => {
    const custom = createBaseMapping({ bg: [30, 30, 46], fg: [205, 214, 244] });
    expect(custom.rgb8(255, 255, 255)).toEqual([30, 30, 46]);
    expect(custom.rgb8(0, 0, 0)).toEqual([205, 214, 244]);
  });

  it('agrees between the float, 8-bit and packed entry points', () => {
    for (const [r, g, b] of [
      [12, 200, 90],
      [255, 128, 0],
      [3, 3, 250],
      [128, 128, 128],
    ] as const) {
      const f = base.rgb(r / 255, g / 255, b / 255).map((v) => Math.round(v * 255));
      expect(base.rgb8(r, g, b)).toEqual(f);
      const p = base.packed(r, g, b);
      expect([p >> 16, (p >> 8) & 255, p & 255]).toEqual(f);
    }
  });
});

describe('base mapping: neutral axis', () => {
  it('is strictly monotonic: lighter gray in, darker gray out', () => {
    let previous = Infinity;
    let previous8 = Infinity;
    for (let g = 0; g <= 255; g++) {
      const l = srgbToOklab(...base.rgb(g / 255, g / 255, g / 255)).L;
      expect(l).toBeLessThan(previous);
      previous = l;
      // After rounding to 8 bits it can only stay or fall.
      const l8 = srgb8ToOklab(...base.rgb8(g, g, g)).L;
      expect(l8).toBeLessThanOrEqual(previous8);
      previous8 = l8;
    }
  });

  it('is the same neutral axis as the v1 function', () => {
    const v1 = createDarkTransform();
    for (let g = 0; g <= 255; g++) expect(base.rgb8(g, g, g)).toEqual(v1.rgb8(g, g, g));
  });
});

describe('base mapping: linearity along blends with white and with black', () => {
  const colors: [number, number, number][] = [
    [1, 0.6, 0],
    [0.1, 0.3, 0.9],
    [0.9, 0.1, 0.4],
    [0, 0, 1],
    [0.2, 0.8, 0.3],
    [0.5, 0.5, 0.5],
  ];
  const mix = (a: number[], b: number[], t: number) =>
    a.map((v, i) => v * (1 - t) + (b[i] as number) * t) as [number, number, number];

  it.each([
    ['white', [1, 1, 1]],
    ['black', [0, 0, 0]],
  ] as const)('a blend with %s maps to the same blend of the mapped ends', (_name, end) => {
    const mappedEnd = base.rgb(end[0], end[1], end[2]);
    for (const color of colors) {
      const mappedColor = base.rgb(...color);
      for (let t = 0; t <= 1.0001; t += 0.125) {
        const got = base.rgb(...mix(color, [...end], t));
        const want = mix(mappedColor, mappedEnd, t);
        for (let c = 0; c < 3; c++) expect(got[c]).toBeCloseTo(want[c] as number, 6);
      }
    }
  });

  it('is continuous: one 8-bit step in never moves the output by more than a few steps', () => {
    for (const r of GRID)
      for (const g of GRID)
        for (const b of GRID) {
          const here = base.rgb(r / 255, g / 255, b / 255);
          for (const [dr, dg, db] of [
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, 1],
          ] as const) {
            if (r + dr > 255 || g + dg > 255 || b + db > 255) continue;
            const there = base.rgb((r + dr) / 255, (g + dg) / 255, (b + db) / 255);
            for (let c = 0; c < 3; c++)
              expect(Math.abs((there[c] as number) - (here[c] as number)) * 255).toBeLessThan(6);
          }
        }
  });
});

describe('base mapping: colors', () => {
  it('turns pastel fills into dark fills of the same hue family', () => {
    const pastels: [number, number, number][] = [
      [255, 204, 204],
      [204, 204, 255],
      [204, 255, 204],
      [219, 234, 254],
      [255, 237, 213],
      [225, 213, 231],
    ];
    for (const pastel of pastels) {
      const out = base.rgb8(...pastel);
      const before = srgb8ToOklab(...pastel);
      const after = srgb8ToOklab(...out);
      expect(after.L).toBeLessThan(0.45);
      // Light text (the mapped black) stays readable on it.
      expect(contrastRatio(fgLuminance, luminance(out))).toBeGreaterThan(7);
      // The tint survives: same dominant channel as before.
      expect(out.indexOf(Math.max(...out))).toBe(pastel.indexOf(Math.max(...pastel)));
      expect(Math.hypot(after.a, after.b)).toBeGreaterThan(0.5 * Math.hypot(before.a, before.b));
    }
  });

  it('leaves vivid light colors (almost) as they are', () => {
    const vivid: [number, number, number][] = [
      [255, 255, 0],
      [255, 152, 0],
      [0, 230, 118],
      [0, 229, 255],
      [255, 0, 0],
      [255, 0, 255],
      [0, 255, 0],
    ];
    for (const color of vivid) {
      const out = base.rgb8(...color);
      for (let c = 0; c < 3; c++)
        expect(Math.abs((out[c] as number) - (color[c] as number))).toBeLessThanOrEqual(26);
    }
    // Fully saturated, light hues are exact fixed points.
    expect(base.rgb8(255, 255, 0)).toEqual([255, 255, 0]);
    expect(base.rgb8(0, 255, 0)).toEqual([0, 255, 0]);
    expect(base.rgb8(255, 128, 0)).toEqual([255, 128, 0]);
  });

  it('lifts dark pure hues to a lightness that reads on the dark page', () => {
    const dark: [number, number, number][] = [
      [0, 0, 255],
      [0, 0, 160],
      [60, 0, 200],
      [90, 0, 140],
      [139, 0, 0],
      [0, 60, 120],
      [28, 42, 122],
    ];
    for (const color of dark) {
      const out = base.rgb8(...color);
      expect(contrastRatio(luminance(out), bgLuminance)).toBeGreaterThan(4.4);
      expect(srgb8ToOklab(...out).L).toBeGreaterThan(srgb8ToOklab(...color).L);
    }
    // Blue stays blue.
    const blue = base.rgb8(0, 0, 255);
    expect(blue[2]).toBeGreaterThan(blue[0]);
    expect(blue[2]).toBeGreaterThan(blue[1]);
  });

  it('lifts the pure hue continuously around the hue circle and only below the knee', () => {
    expect(liftHue(1, 1, 0)).toEqual([1, 1, 0]);
    expect(liftHue(1, 0, 0)).toEqual([1, 0, 0]);
    expect(liftHue(1, 0, 1)).toEqual([1, 0, 1]);
    let previous = liftHue(0, 0, 1);
    for (let i = 1; i <= 1000; i++) {
      // Walk from blue through magenta to red.
      const t = i / 1000;
      const hue: [number, number, number] = t <= 0.5 ? [t * 2, 0, 1] : [1, 0, 2 - t * 2];
      const lifted = liftHue(...hue);
      expect(srgbToOklab(...lifted).L).toBeGreaterThanOrEqual(
        Math.min(LIFT_KNEE, srgbToOklab(...hue).L) - 1e-3,
      );
      for (let c = 0; c < 3; c++)
        expect(Math.abs((lifted[c] as number) - (previous[c] as number))).toBeLessThan(0.02);
      previous = lifted;
    }
  });

  it('never leaves the sRGB gamut, without clipping', () => {
    for (const r of GRID)
      for (const g of GRID)
        for (const b of GRID) {
          const out = base.rgb(r / 255, g / 255, b / 255);
          for (const v of out) {
            expect(v).toBeGreaterThanOrEqual(0);
            expect(v).toBeLessThanOrEqual(1);
          }
        }
  });
});

describe('base mapping: thin text edges', () => {
  it('keeps the text edges of fixtures/text-thin.png at least as clean as the v1 function', async () => {
    // The text is #24292f on white. Every edge pixel is a blend of the two;
    // a clean result maps it to the same blend of the mapped ink and paper.
    // The largest departure from that blend is the halo / banding measure.
    const image = await decodeRgba(await fixture('text-thin.png'));
    const ink = [0x24, 0x29, 0x2f] as const;
    const v1 = createDarkTransform();
    const worst = { v1: 0, v2: 0 };
    let edgePixels = 0;
    for (let y = 0; y < 300; y++) {
      for (let x = 0; x < 540; x++) {
        const i = (y * image.width + x) * 4;
        const p = [image.data[i], image.data[i + 1], image.data[i + 2]] as number[];
        const coverage = (255 - (p[1] as number)) / (255 - ink[1]);
        if (coverage <= 0.02 || coverage >= 0.98) continue;
        const blend = ink.map((v) => 255 + (v - 255) * coverage);
        if (p.some((v, c) => Math.abs(v - (blend[c] as number)) > 1.5)) continue;
        edgePixels++;
        for (const [name, map] of [
          ['v1', v1.rgb8],
          ['v2', base.rgb8],
        ] as const) {
          const mappedInk = map(ink[0], ink[1], ink[2]);
          const mappedPaper = map(255, 255, 255);
          const out = map(p[0] as number, p[1] as number, p[2] as number);
          for (let c = 0; c < 3; c++) {
            const want =
              (mappedInk[c] as number) * coverage + (mappedPaper[c] as number) * (1 - coverage);
            worst[name] = Math.max(worst[name], Math.abs((out[c] as number) - want));
          }
        }
      }
    }
    expect(edgePixels).toBeGreaterThan(5000);
    // Within rounding of a perfect ramp, and no worse than v1.
    expect(worst.v2).toBeLessThanOrEqual(2.5);
    expect(worst.v2).toBeLessThanOrEqual(worst.v1 + 0.5);
  });

  it('keeps an anti-aliased edge between black ink and white paper a straight ramp', () => {
    // Coverage 0..1 of ink over paper, as a rasterizer writes it.
    const ink = base.rgb(0, 0, 0);
    const paper = base.rgb(1, 1, 1);
    for (let coverage = 0; coverage <= 255; coverage++) {
      const v = 1 - coverage / 255;
      const out = base.rgb(v, v, v);
      for (let c = 0; c < 3; c++) {
        const want = (ink[c] as number) * (coverage / 255) + (paper[c] as number) * v;
        expect(out[c]).toBeCloseTo(want, 9);
      }
    }
  });
});
