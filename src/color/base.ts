/**
 * The v2 base color mapping for raster images (SPEC 4.3, "Base color mapping").
 *
 * A color is split into a white part, a black part and a pure-hue part, as in
 * HWB, on the encoded sRGB values:
 *
 *   w = min(r, g, b)      k = 1 - max(r, g, b)      h = 1 - w - k
 *   out = w * bg + k * fg + h * hue'
 *
 * White lands exactly on `bg`, black exactly on `fg`, and the pure hue keeps
 * its color. Because w, k and h are linear along any blend of a color with
 * white or with black, and the pure hue does not change along such a blend,
 * the mapping is linear there too: an anti-aliased edge pixel between ink and
 * paper maps to the same blend of the new ink and the new paper. Encoded sRGB
 * is the working space because that is the space rasterizers blend edges in;
 * the neutral axis is identical to the v1 function, whose text edges were
 * judged clean on `fixtures/text-thin.png`.
 *
 * `hue'` is the pure hue itself unless it is too dark to read on a dark page
 * (blue, blue-violet): then its OKLab lightness is raised toward `LIFT_KNEE`,
 * hue held, chroma reduced only as far as the sRGB gamut requires. The lift
 * is a continuous function of the hue.
 *
 * The output is a convex combination of three in-gamut colors, so it is
 * always in gamut; nothing is ever clipped.
 */

import { inGamut, linearToSrgb, oklabToLinearRgb, srgbToOklab } from './oklab.js';
import { DEFAULT_BG, DEFAULT_FG, type Rgb8 } from './transform.js';

/** Pure hues at least this light (OKLab L) are left exactly as they are. */
export const LIFT_KNEE = 0.62;
/** Below the knee, a pure hue keeps this share of its lightness deficit. */
export const LIFT_REMAINDER = 0.1;

/** Steps per hue sextant in the lookup table. */
const STEPS = 256;

export interface BaseMapping {
  readonly bg: Rgb8;
  readonly fg: Rgb8;
  /** Map an encoded sRGB color given as floats in 0..1; returns floats in 0..1. */
  rgb(r: number, g: number, b: number): [number, number, number];
  /** Map an 8-bit sRGB color. */
  rgb8(r: number, g: number, b: number): [number, number, number];
  /** Map an 8-bit sRGB color to a packed 0xRRGGBB integer. */
  packed(r: number, g: number, b: number): number;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** The lifted version of a pure hue (max channel 1, min channel 0), encoded sRGB. */
export function liftHue(r: number, g: number, b: number): [number, number, number] {
  const lab = srgbToOklab(r, g, b);
  if (lab.L >= LIFT_KNEE) return [r, g, b];
  const L = LIFT_KNEE - LIFT_REMAINDER * (LIFT_KNEE - lab.L);
  let lin = oklabToLinearRgb(L, lab.a, lab.b);
  if (!inGamut(lin)) {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 24; i++) {
      const s = (lo + hi) / 2;
      if (inGamut(oklabToLinearRgb(L, s * lab.a, s * lab.b))) lo = s;
      else hi = s;
    }
    lin = oklabToLinearRgb(L, lo * lab.a, lo * lab.b);
  }
  return [linearToSrgb(clamp01(lin.r)), linearToSrgb(clamp01(lin.g)), linearToSrgb(clamp01(lin.b))];
}

/**
 * Pure hue of sextant `s` at position `t` in 0..1. The sextants walk the hue
 * circle red, yellow, green, cyan, blue, magenta; `t` is the share of the
 * middle channel.
 */
function pureHue(s: number, t: number): [number, number, number] {
  switch (s) {
    case 0:
      return [1, t, 0];
    case 1:
      return [t, 1, 0];
    case 2:
      return [0, 1, t];
    case 3:
      return [0, t, 1];
    case 4:
      return [t, 0, 1];
    default:
      return [1, 0, t];
  }
}

let hueTable: Float32Array | null = null;
/** Lifted pure hues, 6 sextants of STEPS + 1 entries, three floats each. */
function liftedHues(): Float32Array {
  if (hueTable) return hueTable;
  const table = new Float32Array(6 * (STEPS + 1) * 3);
  for (let s = 0; s < 6; s++) {
    for (let i = 0; i <= STEPS; i++) {
      const [r, g, b] = pureHue(s, i / STEPS);
      const lifted = liftHue(r, g, b);
      table.set(lifted, (s * (STEPS + 1) + i) * 3);
    }
  }
  hueTable = table;
  return table;
}

export function createBaseMapping(opts: { bg?: Rgb8; fg?: Rgb8 } = {}): BaseMapping {
  const bg8 = opts.bg ?? DEFAULT_BG;
  const fg8 = opts.fg ?? DEFAULT_FG;
  const bg = bg8.map((v) => v / 255) as [number, number, number];
  const fg = fg8.map((v) => v / 255) as [number, number, number];
  const hues = liftedHues();

  const rgb = (r: number, g: number, b: number): [number, number, number] => {
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const h = mx - mn;
    const w = mn;
    const k = 1 - mx;
    const out: [number, number, number] = [
      w * bg[0] + k * fg[0],
      w * bg[1] + k * fg[1],
      w * bg[2] + k * fg[2],
    ];
    if (h <= 0) return out;
    // Sextant and the share of the middle channel.
    let s: number;
    let t: number;
    if (mx === r) {
      if (mn === b) [s, t] = [0, (g - b) / h];
      else [s, t] = [5, (b - g) / h];
    } else if (mx === g) {
      if (mn === b) [s, t] = [1, (r - b) / h];
      else [s, t] = [2, (b - r) / h];
    } else if (mn === r) [s, t] = [3, (g - r) / h];
    else [s, t] = [4, (r - g) / h];
    const pos = t * STEPS;
    const i0 = Math.min(STEPS - 1, Math.floor(pos));
    const f = pos - i0;
    const at = (s * (STEPS + 1) + i0) * 3;
    for (let c = 0; c < 3; c++) {
      const a = hues[at + c] as number;
      const z = hues[at + 3 + c] as number;
      out[c] = (out[c] as number) + h * (a + (z - a) * f);
    }
    return out;
  };

  const rgb8 = (r: number, g: number, b: number): [number, number, number] => {
    const out = rgb(r / 255, g / 255, b / 255);
    return [Math.round(out[0] * 255), Math.round(out[1] * 255), Math.round(out[2] * 255)];
  };

  const packed = (r: number, g: number, b: number): number => {
    const out = rgb(r / 255, g / 255, b / 255);
    return (
      (Math.round(out[0] * 255) << 16) | (Math.round(out[1] * 255) << 8) | Math.round(out[2] * 255)
    );
  };

  return { bg: bg8, fg: fg8, rgb, rgb8, packed };
}
