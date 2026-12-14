import { describe, expect, it } from 'vitest';
import {
  chroma,
  hueDegrees,
  linearToSrgb,
  oklabToLinearRgb,
  srgb8ToOklab,
  srgbToLinear,
  srgbToOklab,
} from '../src/color/oklab.js';
import { createDarkTransform, DEFAULT_BG, DEFAULT_FG } from '../src/color/transform.js';

const GRID = [0, 17, 34, 51, 68, 85, 102, 119, 136, 153, 170, 187, 204, 221, 238, 255];

function hueDelta(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

describe('oklab', () => {
  it('round-trips the transfer function', () => {
    for (let i = 0; i <= 255; i++) {
      expect(linearToSrgb(srgbToLinear(i / 255)) * 255).toBeCloseTo(i, 6);
    }
  });

  it('round-trips sRGB -> OKLab -> sRGB to well under one 8-bit step', () => {
    for (const r of GRID)
      for (const g of GRID)
        for (const b of GRID) {
          const lab = srgb8ToOklab(r, g, b);
          const lin = oklabToLinearRgb(lab.L, lab.a, lab.b);
          expect(Math.abs(linearToSrgb(Math.max(0, lin.r)) * 255 - r)).toBeLessThan(0.01);
          expect(Math.abs(linearToSrgb(Math.max(0, lin.g)) * 255 - g)).toBeLessThan(0.01);
          expect(Math.abs(linearToSrgb(Math.max(0, lin.b)) * 255 - b)).toBeLessThan(0.01);
        }
  });

  it('gives the reference values for white, black and the primaries', () => {
    expect(srgbToOklab(1, 1, 1).L).toBeCloseTo(1, 5);
    expect(chroma(srgbToOklab(1, 1, 1))).toBeLessThan(1e-4);
    expect(srgbToOklab(0, 0, 0).L).toBe(0);
    const red = srgbToOklab(1, 0, 0);
    expect(red.L).toBeCloseTo(0.628, 3);
    expect(red.a).toBeCloseTo(0.2249, 3);
    expect(red.b).toBeCloseTo(0.1258, 3);
    const blue = srgbToOklab(0, 0, 1);
    expect(blue.L).toBeCloseTo(0.452, 3);
    expect(blue.a).toBeCloseTo(-0.0324, 3);
    expect(blue.b).toBeCloseTo(-0.3115, 3);
  });
});

describe('dark transform', () => {
  const t = createDarkTransform();

  it('maps pure white exactly to the background', () => {
    expect(t.rgb8(255, 255, 255)).toEqual([...DEFAULT_BG]);
  });

  it('maps pure black exactly to the foreground', () => {
    expect(t.rgb8(0, 0, 0)).toEqual([...DEFAULT_FG]);
  });

  it('honors custom background and foreground exactly', () => {
    const pairs: [[number, number, number], [number, number, number]][] = [
      [
        [0, 0, 0],
        [255, 255, 255],
      ],
      [
        [22, 27, 34],
        [201, 209, 217],
      ],
      [
        [30, 30, 46],
        [205, 214, 244],
      ],
      [
        [40, 44, 52],
        [171, 178, 191],
      ],
    ];
    for (const [bg, fg] of pairs) {
      const c = createDarkTransform({ bg, fg });
      expect(c.rgb8(255, 255, 255)).toEqual(bg);
      expect(c.rgb8(0, 0, 0)).toEqual(fg);
    }
  });

  it('is strictly monotonic and continuous along the neutral axis', () => {
    // Exact (float) mapping: strictly decreasing in every channel and in
    // lightness. 8-bit mapping: never increasing, and one input step never
    // moves an output channel by more than one step (the output range is
    // narrower than the input range, so some neighbors share a byte).
    let prev = t.rgb(0, 0, 0);
    let prevL = srgbToOklab(...prev).L;
    let prev8 = t.rgb8(0, 0, 0);
    for (let g = 1; g <= 255; g++) {
      const cur = t.rgb(g / 255, g / 255, g / 255);
      const curL = srgbToOklab(...cur).L;
      const cur8 = t.rgb8(g, g, g);
      for (let ch = 0; ch < 3; ch++) {
        expect(cur[ch]).toBeLessThan(prev[ch] as number);
        expect(cur8[ch]).toBeLessThanOrEqual(prev8[ch] as number);
        expect((prev8[ch] as number) - (cur8[ch] as number)).toBeLessThanOrEqual(1);
      }
      expect(curL).toBeLessThan(prevL);
      prev = cur;
      prevL = curL;
      prev8 = cur8;
    }
  });

  it('keeps near-neutral colors next to the neutral axis (no seam at r=g=b)', () => {
    for (let g = 1; g <= 254; g++) {
      const axis = t.rgb8(g, g, g);
      for (const d of [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
        [-1, 0, 0],
        [0, -1, 0],
        [0, 0, -1],
      ] as const) {
        const near = t.rgb8(g + d[0], g + d[1], g + d[2]);
        for (let ch = 0; ch < 3; ch++) {
          expect(Math.abs((near[ch] as number) - (axis[ch] as number))).toBeLessThanOrEqual(3);
        }
      }
    }
  });

  it('never leaves the sRGB gamut', () => {
    for (const r of GRID)
      for (const g of GRID)
        for (const b of GRID) {
          const out = t.rgb(r / 255, g / 255, b / 255);
          for (const v of out) {
            expect(v).toBeGreaterThanOrEqual(0);
            expect(v).toBeLessThanOrEqual(1);
          }
        }
  });

  it('preserves hue: gamut mapping reduces chroma instead of clipping channels', () => {
    // With neutral bg/fg there is no tint, so the output hue must equal the
    // input hue. Channel clipping would bend the hue of saturated colors.
    for (const vivid of [true, false]) {
      const neutral = createDarkTransform({ bg: [16, 16, 16], fg: [240, 240, 240], vivid });
      for (const r of GRID)
        for (const g of GRID)
          for (const b of GRID) {
            const inLab = srgb8ToOklab(r, g, b);
            if (chroma(inLab) < 0.02) continue;
            const o = neutral.rgb(r / 255, g / 255, b / 255);
            const outLab = srgbToOklab(o[0], o[1], o[2]);
            if (chroma(outLab) < 0.005) continue;
            expect(hueDelta(hueDegrees(inLab), hueDegrees(outLab))).toBeLessThan(0.5);
            expect(chroma(outLab)).toBeLessThanOrEqual(chroma(inLab) + 1e-6);
          }
    }
  });

  it('flips lightness: darker inputs of the same hue come out lighter', () => {
    const ramps: [number, number, number][][] = [
      [
        [20, 40, 90],
        [40, 80, 160],
        [90, 130, 210],
        [170, 195, 240],
        [225, 235, 250],
      ],
      [
        [60, 10, 10],
        [140, 30, 30],
        [210, 70, 70],
        [240, 150, 150],
        [252, 225, 225],
      ],
      [
        [40, 40, 0],
        [110, 110, 10],
        [190, 190, 30],
        [240, 240, 90],
        [252, 252, 200],
      ],
    ];
    for (const ramp of ramps) {
      const ls = ramp.map((c) => srgb8ToOklab(...t.rgb8(...c)).L);
      for (let i = 1; i < ls.length; i++) expect(ls[i]).toBeLessThan(ls[i - 1] as number);
    }
  });

  it('is continuous: adjacent inputs give adjacent outputs', () => {
    let worst = 0;
    for (const r of GRID)
      for (const g of GRID)
        for (const b of GRID) {
          const base = t.rgb(r / 255, g / 255, b / 255);
          for (const d of [
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, 1],
          ] as const) {
            const rr = r + d[0];
            const gg = g + d[1];
            const bb = b + d[2];
            if (rr > 255 || gg > 255 || bb > 255) continue;
            const o = t.rgb(rr / 255, gg / 255, bb / 255);
            for (let ch = 0; ch < 3; ch++) {
              worst = Math.max(worst, Math.abs((o[ch] as number) - (base[ch] as number)) * 255);
            }
          }
        }
    // One 8-bit input step moves any output channel by a bounded number of
    // steps. The steepest spots are kinks of the sRGB gamut surface, where the
    // mapping is continuous but not smooth (about 9 steps at worst).
    expect(worst).toBeLessThan(10);
  });

  describe('vivid strategy', () => {
    const plain = createDarkTransform({ vivid: false });

    it('keeps light saturated colors colorful instead of muddy', () => {
      const vividInputs: [number, number, number][] = [
        [255, 255, 0],
        [255, 235, 59],
        [255, 165, 0],
        [0, 255, 0],
        [0, 255, 255],
        [188, 189, 34],
      ];
      for (const c of vividInputs) {
        const withStrategy = srgb8ToOklab(...t.rgb8(...c));
        const without = srgb8ToOklab(...plain.rgb8(...c));
        expect(chroma(withStrategy)).toBeGreaterThan(chroma(without) * 1.2);
        expect(withStrategy.L).toBeGreaterThanOrEqual(0.44);
        expect(withStrategy.L).toBeLessThanOrEqual(0.81);
      }
    });

    it('still lets inverted (light) text sit on former highlighter colors', () => {
      // Black text on a vivid light fill becomes fg-colored text on the mapped
      // fill. Require at least WCAG large-text contrast (3:1) with margin.
      const lum = (c: readonly number[]) =>
        0.2126 * srgbToLinear((c[0] as number) / 255) +
        0.7152 * srgbToLinear((c[1] as number) / 255) +
        0.0722 * srgbToLinear((c[2] as number) / 255);
      const fgY = lum(DEFAULT_FG);
      for (const c of [
        [255, 255, 0],
        [255, 235, 59],
        [255, 165, 0],
        [0, 255, 0],
        [0, 255, 255],
      ] as [number, number, number][]) {
        const y = lum(t.rgb8(...c));
        expect((fgY + 0.05) / (y + 0.05)).toBeGreaterThan(3.8);
      }
    });

    it('leaves low-chroma colors (pastels, tinted grays) on the plain curve', () => {
      for (const c of [
        [246, 248, 250],
        [219, 234, 254],
        [220, 252, 231],
        [208, 215, 222],
        [87, 96, 106],
      ] as [number, number, number][]) {
        expect(t.rgb8(...c)).toEqual(plain.rgb8(...c));
      }
    });

    it('turns pastel fills into dark tinted fills that stay apart from the page', () => {
      for (const c of [
        [219, 234, 254],
        [220, 252, 231],
        [252, 231, 243],
        [255, 248, 197],
      ] as [number, number, number][]) {
        const out = srgb8ToOklab(...t.rgb8(...c));
        expect(out.L).toBeLessThan(0.32);
        expect(out.L).toBeGreaterThan(srgb8ToOklab(...DEFAULT_BG).L);
        expect(chroma(out)).toBeGreaterThan(0.015);
      }
    });
  });
});
