import { describe, expect, it } from 'vitest';
import {
  createBaseMapping,
  DEPTH_GAIN,
  LIFT_CONTRAST,
  liftToLuminance,
  VIVID_FROM,
  VIVID_FULL,
} from '../src/color/base.js';
import {
  contrastRatio,
  relativeLuminance8,
  srgb8ToOklab,
  srgbToLinear,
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

describe('base mapping: blends with white and with black', () => {
  const mix = (a: readonly number[], b: readonly number[], t: number) =>
    a.map((v, i) => v * (1 - t) + (b[i] as number) * t) as [number, number, number];
  const y = (c: readonly number[]) =>
    0.2126 * srgbToLinear(c[0] as number) +
    0.7152 * srgbToLinear(c[1] as number) +
    0.0722 * srgbToLinear(c[2] as number);
  const WHITE = [1, 1, 1] as const;
  const BLACK = [0, 0, 0] as const;

  // Ink and colors without a black part: an edge pixel against the paper is
  // exactly the blend of the mapped color and the mapped paper.
  const exact: [number, number, number][] = [
    [0.5, 0.5, 0.5], // gray
    [0.14, 0.16, 0.18], // dark ink with a tint
    [0.2, 0.25, 0.33], // slate
    [0, 0, 1], // pure blue: lifted, but as a pure hue
    [1, 0.6, 0], // orange
    [1, 0.8, 0.8], // pastel
    [0.2, 1, 0.3], // vivid green
  ];
  it('a blend with white maps exactly to the same blend of the mapped ends', () => {
    const paper = base.rgb(1, 1, 1);
    for (const color of exact) {
      const mapped = base.rgb(...color);
      for (let t = 0; t <= 1.0001; t += 0.125) {
        const got = base.rgb(...mix(color, WHITE, t));
        const want = mix(mapped, paper, t);
        for (let c = 0; c < 3; c++) expect(got[c], `${color} ${t}`).toBeCloseTo(want[c]!, 6);
      }
    }
  });

  // A vivid color with a black part is kept, or lifted just enough. Its
  // blends with white get darker like the exact blend until they would not
  // read; then they hold that contrast for a while, and fall to the paper.
  // Every edge pixel lies between the color itself and the exact blend: never
  // lighter than the color (no halo), never darker than the blend (no dark
  // rim).
  const lifted: [number, number, number][] = [
    [0.75, 0.53, 0], // dark yellow that reads
    [0.2, 0.9, 0.3], // vivid green that reads
    [0, 0.39, 0], // dark green
    [0.5, 0, 0], // dark red
    [0, 0, 0.5], // navy
    [0.1, 0.3, 0.9],
    [0.04, 0.41, 0.85], // link blue
    [0.1, 0.5, 0.22],
    [0.55, 0.34, 0.29], // brown
  ];
  it('a vivid color with a black part blends with white between its own color and the exact blend', () => {
    const paper = base.rgb(1, 1, 1);
    for (const color of lifted) {
      const mapped = base.rgb(...color);
      let previous = Infinity;
      for (let t = 0; t <= 1.0001; t += 1 / 64) {
        const got = base.rgb(...mix(color, WHITE, t));
        const blend = mix(mapped, paper, t);
        expect(y(got), `${color} ${t}`).toBeLessThanOrEqual(y(mapped) + 1e-3);
        expect(y(got), `${color} ${t}`).toBeGreaterThanOrEqual(y(blend) - 1e-3);
        // More paper never makes it lighter.
        expect(y(got)).toBeLessThanOrEqual(previous + 1e-3);
        previous = y(got);
      }
    }
  });

  it('a blend of a neutral color with black is exact; of any color, it never dips below both ends', () => {
    const ink = base.rgb(0, 0, 0);
    const gray = base.rgb(0.5, 0.5, 0.5);
    for (let t = 0; t <= 1.0001; t += 0.125) {
      const got = base.rgb(...mix([0.5, 0.5, 0.5], BLACK, t));
      const want = mix(gray, ink, t);
      for (let c = 0; c < 3; c++) expect(got[c]).toBeCloseTo(want[c]!, 6);
    }
    // The edge between a color and black ink on it: no pixel darker than
    // the darker of the two ends (the mapped color; the ink is light).
    for (const color of [...exact, ...lifted]) {
      const floor = Math.min(y(base.rgb(...color)), y(ink));
      for (let t = 0; t <= 1.0001; t += 1 / 64) {
        expect(y(base.rgb(...mix(color, BLACK, t))), `${color} ${t}`).toBeGreaterThanOrEqual(
          Math.min(floor, LIFT_CONTRAST * (bgLuminance + 0.05) - 0.05) - 2e-3,
        );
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

  // The most contrast a lifted color may end with: LIFT_CONTRAST, the margin
  // for rounding, and the share a black part adds (DEPTH_GAIN).
  const liftLimit = (color: [number, number, number]): number => {
    const white = Math.min(...color);
    const black = 1 - Math.max(...color) / 255;
    const own = color.map((v) => srgbToLinear((v - white) / (255 - white)));
    const target = LIFT_CONTRAST * (bgLuminance + 0.05) - 0.05;
    const missing = Math.max(0, target - (0.2126 * own[0]! + 0.7152 * own[1]! + 0.0722 * own[2]!));
    return LIFT_CONTRAST + 0.12 + (DEPTH_GAIN * black * missing) / (bgLuminance + 0.05);
  };

  it('lifts dark vivid colors to the contrast that reads on the dark page, and no further', () => {
    // No white and no black in these: exactly as far as needed.
    const pure: [number, number, number][] = [
      [0, 0, 255],
      [80, 0, 255],
      [140, 0, 255],
      [0, 40, 255],
    ];
    for (const color of pure) {
      const out = base.rgb8(...color);
      const contrast = contrastRatio(luminance(out), bgLuminance);
      expect(contrast, String(color)).toBeGreaterThanOrEqual(LIFT_CONTRAST);
      expect(contrast, String(color)).toBeLessThan(LIFT_CONTRAST + 0.12);
    }
    // With a black part: a little further, by no more than the black part allows.
    const dark: [number, number, number][] = [
      [0, 0, 160],
      [60, 0, 200],
      [90, 0, 140],
      [139, 0, 0],
      [0, 60, 120],
      [0, 120, 0],
      [128, 0, 0],
      [0, 0, 128],
      [75, 0, 130],
    ];
    for (const color of dark) {
      const out = base.rgb8(...color);
      const contrast = contrastRatio(luminance(out), bgLuminance);
      expect(contrast, String(color)).toBeGreaterThanOrEqual(LIFT_CONTRAST);
      expect(contrast, String(color)).toBeLessThan(liftLimit(color));
      expect(contrast, String(color)).toBeLessThan(LIFT_CONTRAST + 2);
      expect(srgb8ToOklab(...out).L).toBeGreaterThan(srgb8ToOklab(...color).L);
    }
    // Blue stays blue.
    const blue = base.rgb8(0, 0, 255);
    expect(blue[2]).toBeGreaterThan(blue[0]);
    expect(blue[2]).toBeGreaterThan(blue[1]);
  });

  it('keeps the deep tones of a color scale apart: the deeper, the lighter', () => {
    // All of these are too dark to read; lifted to one and the same contrast
    // they would be one color.
    const scales: [number, number, number][][] = [
      [
        [46, 126, 188],
        [23, 100, 171],
        [8, 74, 145],
        [8, 54, 116],
        [8, 48, 107],
      ],
      [
        [0, 0, 230],
        [0, 0, 200],
        [0, 0, 170],
        [0, 0, 140],
      ],
      [
        [203, 24, 29],
        [165, 15, 21],
        [103, 0, 13],
      ],
    ];
    for (const scale of scales) {
      const contrasts = scale.map((color) =>
        contrastRatio(luminance(base.rgb8(...color)), bgLuminance),
      );
      for (let k = 1; k < contrasts.length; k++)
        expect(contrasts[k]!, String(scale[k])).toBeGreaterThan(contrasts[k - 1]! * 1.02);
    }
  });

  it('does not change a vivid color that already reads, but for its white part', () => {
    // No white part: exact fixed points.
    for (const color of [
      [191, 135, 0],
      [128, 128, 0],
      [0, 160, 60],
      [255, 0, 0],
      [230, 90, 0],
    ] as [number, number, number][]) {
      expect(base.rgb8(...color), String(color)).toEqual(color);
    }
    // With a white part and still readable without it: darker by exactly
    // that part.
    for (const color of [
      [255, 127, 14],
      [234, 88, 12],
      [255, 200, 40],
    ] as [number, number, number][]) {
      const white = Math.min(...color) / 255;
      expect(base.rgb8(...color), String(color)).toEqual(
        color.map((v, c) => Math.round(v - white * (255 - DEFAULT_BG[c]!))),
      );
    }
    // With a white part that costs it its contrast: lifted back to it, as
    // long as it has black to give.
    for (const color of [
      [44, 160, 44],
      [22, 163, 74],
      [36, 150, 237],
      [31, 119, 180],
    ] as [number, number, number][]) {
      const out = base.rgb8(...color);
      const contrast = contrastRatio(luminance(out), bgLuminance);
      expect(contrast, String(color)).toBeGreaterThanOrEqual(LIFT_CONTRAST);
      expect(contrast, String(color)).toBeLessThan(liftLimit(color));
      const before = srgb8ToOklab(...color);
      const after = srgb8ToOklab(...out);
      expect(
        Math.hypot(after.L - before.L, after.a - before.a, after.b - before.b),
        String(color),
      ).toBeLessThan(0.08);
    }
  });

  it('gives a chart line the color of its legend swatch, give or take the lift', () => {
    // The swatch is a kept region: the original color. The line is mapped.
    for (const color of [
      [9, 105, 218],
      [188, 76, 0],
      [26, 127, 55],
    ] as [number, number, number][]) {
      const line = srgb8ToOklab(...base.rgb8(...color));
      const swatch = srgb8ToOklab(...color);
      // (The mapping of round 3A was 0.11, 0.19 and 0.31 away.)
      expect(Math.hypot(line.L - swatch.L, line.a - swatch.a, line.b - swatch.b)).toBeLessThan(
        0.09,
      );
    }
  });

  it('turns ink light whole, and blends into keeping a color between the two thresholds', () => {
    const turned = (r: number, g: number, b: number) => {
      // black -> fg, white -> bg, the hue as it is (none of these hues is lifted).
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      return [r, g, b].map((v, c) =>
        Math.round((mn / 255) * DEFAULT_BG[c]! + (1 - mx / 255) * DEFAULT_FG[c]! + (v - mn)),
      );
    };
    // Share of hue below VIVID_FROM: ink.
    const ink: [number, number, number] = [60, 70, 50];
    expect((70 - 50) / (255 - 50)).toBeLessThan(VIVID_FROM);
    expect(base.rgb8(...ink)).toEqual(turned(...ink));
    // Above VIVID_FULL and readable: kept.
    const vivid: [number, number, number] = [0, 170, 30];
    expect(170 / 255).toBeGreaterThan(VIVID_FULL);
    expect(base.rgb8(...vivid)).toEqual(vivid);
    // In between: between the two answers, on every channel.
    const shade = 80 / 255;
    expect(shade).toBeGreaterThan(VIVID_FROM);
    expect(shade).toBeLessThan(VIVID_FULL);
    const dark: [number, number, number] = [0, 80, 0];
    const out = base.rgb8(...dark);
    const all = turned(...dark);
    for (let c = 0; c < 3; c++) {
      expect(out[c]!).toBeLessThanOrEqual(all[c]!);
      expect(out[c]!).toBeGreaterThanOrEqual(dark[c]!);
    }
    expect(out).not.toEqual(all);
  });

  it('lifts a pure hue continuously around the hue circle, and only when it is too dark', () => {
    const target = LIFT_CONTRAST * (bgLuminance + 0.05) - 0.05;
    expect(liftToLuminance(1, 1, 0, target)).toEqual([1, 1, 0]);
    expect(liftToLuminance(1, 0, 0, target)).toEqual([1, 0, 0]);
    expect(liftToLuminance(1, 0, 1, target)).toEqual([1, 0, 1]);
    let previous = liftToLuminance(0, 0, 1, target);
    for (let i = 1; i <= 1000; i++) {
      // Walk from blue through magenta to red.
      const t = i / 1000;
      const hue: [number, number, number] = t <= 0.5 ? [t * 2, 0, 1] : [1, 0, 2 - t * 2];
      const lifted = liftToLuminance(...hue, target);
      const y = luminance(lifted.map((v) => Math.round(v * 255)));
      expect(contrastRatio(y, bgLuminance)).toBeGreaterThan(LIFT_CONTRAST - 0.05);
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
