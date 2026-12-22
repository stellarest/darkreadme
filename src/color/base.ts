/**
 * The base color mapping of the selective engine (SPEC 4.3, "Base color
 * mapping").
 *
 * A color is split into a white part, a black part and a pure-hue part, as in
 * HWB, on the encoded sRGB values:
 *
 *   w = min(r, g, b)      k = 1 - max(r, g, b)      h = 1 - w - k
 *
 * The white part is paper showing through; it always becomes `bg`. For the
 * rest there are two answers, and the mapping moves between them:
 *
 *   kept   = w * bg + h * hue             the color itself, minus its paper
 *   turned = w * bg + k * fg + h * hue'   black turned into `fg`, as ink is
 *
 * - Ink (black, grays, dark colors with little hue in them) is `turned`:
 *   pure black lands exactly on `fg`, pure white exactly on `bg`, the grays
 *   lie on the straight line between them.
 * - A vivid color is `kept` when that reads on the dark page, so that a chart
 *   line stays the color of its legend swatch. When it does not (pure blue,
 *   deep purple, dark red, dark green), it moves from `kept` toward `turned`
 *   only as far as it takes to reach LIFT_CONTRAST against `bg`, and no
 *   further. `hue'` is the pure hue lifted to that same contrast (OKLab
 *   lightness raised, hue held, chroma reduced only as far as the sRGB gamut
 *   requires), so `turned` reaches it whenever the color has no white in it.
 *   One exception to "no further": a color with a black part goes a little
 *   past it, the more the deeper it is (DEPTH_GAIN), so that the deep tones
 *   of a color scale do not all land on the same lightness.
 * - How vivid a color is, is the share of hue in what is not white,
 *   `s = h / (h + k)`: ink up to VIVID_FROM, vivid from VIVID_FULL, a smooth
 *   blend of the two answers in between.
 *
 * Both answers are linear along any blend of a color with white, and `s` and
 * the hue do not change along it. So for ink and for colors without a black
 * part, an anti-aliased edge pixel between the color and the paper maps
 * exactly to the same blend of the new color and the new paper. The blends of
 * a vivid color that has a black part follow `kept` down to LIFT_CONTRAST,
 * hold that contrast for a while and then fall to `bg` on the line of
 * `turned`: its edge pixels are never lighter than the color itself and never
 * darker than the exact blend. Encoded sRGB is the working space because that
 * is the space rasterizers blend edges in.
 *
 * The output is a blend of in-gamut colors, so it is always in gamut; nothing
 * is ever clipped.
 */

import { inGamut, linearToSrgb, oklabToLinearRgb, srgbToLinear, srgbToOklab } from './oklab.js';
import { DEFAULT_BG, DEFAULT_FG, type Rgb8 } from './transform.js';

/** Contrast against `bg` up to which a vivid color that is too dark is lifted. */
export const LIFT_CONTRAST = 4.5;
/**
 * The lift aims this much higher, so that the color still reaches
 * LIFT_CONTRAST after rounding to 8 bits.
 */
export const LIFT_MARGIN = 0.03;
/**
 * A vivid color that is too dark is lifted a little past LIFT_CONTRAST, in
 * proportion to its black part and to how far its hue part falls short:
 * by this much of `black part * missing luminance`. Without it every deep
 * tone of a sequential color scale would land on one and the same lightness;
 * with it the deeper tone ends the lighter one, as ink does.
 */
export const DEPTH_GAIN = 1;
/** Share of hue in what is not white up to which a color is ink... */
export const VIVID_FROM = 0.2;
/** ...and from which it is a color of its own. */
export const VIVID_FULL = 0.42;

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

// Encoded sRGB -> linear light by table, for the luminance of mapped colors.
const LINEAR_STEPS = 4096;
const LINEAR = new Float64Array(LINEAR_STEPS + 2);
for (let i = 0; i <= LINEAR_STEPS + 1; i++) LINEAR[i] = srgbToLinear(i / LINEAR_STEPS);
function linear(v: number): number {
  const pos = (v < 0 ? 0 : v > 1 ? 1 : v) * LINEAR_STEPS;
  const i = Math.floor(pos);
  const a = LINEAR[i] as number;
  return a + ((LINEAR[i + 1] as number) - a) * (pos - i);
}
/** WCAG relative luminance of an encoded sRGB color. */
const luminance = (r: number, g: number, b: number) =>
  0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
export { luminance as encodedLuminance };

/**
 * Lift an encoded sRGB color to the relative luminance `target` when it is
 * darker: OKLab lightness raised, hue held, chroma reduced only as far as the
 * gamut requires. A color that is light enough is returned as it is.
 */
export function liftToLuminance(
  r: number,
  g: number,
  b: number,
  target: number,
): [number, number, number] {
  if (luminance(r, g, b) >= target) return [r, g, b];
  const lab = srgbToOklab(r, g, b);
  /** The color of that luminance with the chroma scaled by `scale`. */
  const at = (scale: number) => {
    let lo = lab.L;
    let hi = 1;
    for (let i = 0; i < 32; i++) {
      const mid = (lo + hi) / 2;
      const lin = oklabToLinearRgb(mid, scale * lab.a, scale * lab.b);
      if (0.2126 * lin.r + 0.7152 * lin.g + 0.0722 * lin.b < target) lo = mid;
      else hi = mid;
    }
    return oklabToLinearRgb(hi, scale * lab.a, scale * lab.b);
  };
  let lin = at(1);
  if (!inGamut(lin)) {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 20; i++) {
      const scale = (lo + hi) / 2;
      if (inGamut(at(scale))) lo = scale;
      else hi = scale;
    }
    lin = at(lo);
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

/** Pure hues lifted to `target`: 6 sextants of STEPS + 1 entries, three floats each. */
function liftedHues(target: number): Float32Array {
  const table = new Float32Array(6 * (STEPS + 1) * 3);
  for (let s = 0; s < 6; s++) {
    for (let i = 0; i <= STEPS; i++) {
      const [r, g, b] = pureHue(s, i / STEPS);
      table.set(liftToLuminance(r, g, b, target), (s * (STEPS + 1) + i) * 3);
    }
  }
  return table;
}

const hueTables = new Map<number, Float32Array>();

export function createBaseMapping(opts: { bg?: Rgb8; fg?: Rgb8 } = {}): BaseMapping {
  const bg8 = opts.bg ?? DEFAULT_BG;
  const fg8 = opts.fg ?? DEFAULT_FG;
  const bg = bg8.map((v) => v / 255) as [number, number, number];
  const fg = fg8.map((v) => v / 255) as [number, number, number];
  // The luminance a vivid color is lifted to. Never more than nearly white
  // can give (a very light `bg`).
  const target = Math.min(
    0.9,
    (LIFT_CONTRAST + LIFT_MARGIN) * (luminance(bg[0], bg[1], bg[2]) + 0.05) - 0.05,
  );
  let table = hueTables.get(target);
  if (!table) hueTables.set(target, (table = liftedHues(target)));
  const hues = table;

  const rgb = (r: number, g: number, b: number): [number, number, number] => {
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const h = mx - mn;
    const w = mn;
    const k = 1 - mx;
    // `turned`, without the hue part yet: exactly the gray axis.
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
    // How vivid: 0 for ink, which is `turned` whole.
    const x = (h / (h + k) - VIVID_FROM) / (VIVID_FULL - VIVID_FROM);
    if (x <= 0) return out;
    const vivid = x >= 1 ? 1 : x * x * (3 - 2 * x);
    // `kept`: the white part to `bg`, the rest as it is.
    const kept0 = r - w * (1 - bg[0]);
    const kept1 = g - w * (1 - bg[1]);
    const kept2 = b - w * (1 - bg[2]);
    // The least of the way from `kept` to `turned` that reads.
    let lift = 0;
    if (luminance(kept0, kept1, kept2) < target) {
      // What it has to reach: `target`, and a little more for a color with a
      // black part whose own hue part is too dark as well (see DEPTH_GAIN).
      let goal = target;
      if (k > 0) {
        const own = 1 / (1 - w);
        const deficit = target - luminance((r - w) * own, (g - w) * own, (b - w) * own);
        if (deficit > 0) goal += DEPTH_GAIN * k * deficit;
      }
      lift = 1;
      if (luminance(out[0], out[1], out[2]) > goal) {
        let lo = 0;
        for (let i = 0; i < 12; i++) {
          const mid = (lo + lift) / 2;
          const y = luminance(
            kept0 + (out[0] - kept0) * mid,
            kept1 + (out[1] - kept1) * mid,
            kept2 + (out[2] - kept2) * mid,
          );
          if (y < goal) lo = mid;
          else lift = mid;
        }
      }
    }
    const stay = vivid * (1 - lift);
    out[0] -= stay * (out[0] - kept0);
    out[1] -= stay * (out[1] - kept1);
    out[2] -= stay * (out[2] - kept2);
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
