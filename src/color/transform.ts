/**
 * The dark-mode color function shared by the raster and the SVG transforms.
 *
 * Strategy (see also notes in docs once the engine settles):
 *
 * 1. Neutral axis. A gray with encoded sRGB value g maps to
 *    `fg + (bg - fg) * g`, per channel, in encoded sRGB. White therefore lands
 *    exactly on `bg` and black exactly on `fg`, the mapping is linear, so it is
 *    continuous and strictly monotonic, and an anti-aliased edge pixel (a
 *    gamma-space blend of ink and paper, which is what rasterizers produce)
 *    maps to the same gamma-space blend of the new ink and paper. Thin text
 *    keeps its weight instead of getting thinner or growing halos.
 *
 * 2. Chromatic colors. The color is taken to OKLab. Its lightness L picks the
 *    gray of equal lightness, that gray is sent through the neutral axis, and
 *    the result supplies the new lightness and a small tint (bg and fg are not
 *    perfectly neutral). The original a/b (hue and chroma) are added back.
 *
 * 3. Vivid colors. Plain lightness inversion sends light saturated colors
 *    (yellow highlighter, orange, lime, cyan) to lightness levels where those
 *    hues cannot be saturated at all, which reads as mud. So the more chroma
 *    a color has, the more its target lightness is pulled from the full
 *    `bg..fg` range into a middle band (`vividLow..vividHigh`), where every
 *    hue still has usable chroma, where the color stays visible against the
 *    dark page, and where inverted (now light) text on top of it stays
 *    readable. Low-chroma colors (pastel fills, tinted grays) are barely
 *    affected and become dark tinted fills. The pull is a smooth function of
 *    chroma, so there is no seam between "neutral" and "vivid" treatment.
 *
 * 4. Near-black inputs have their chroma faded out, because OKLab overstates
 *    chroma there and the flip to near-white would amplify invisible noise.
 *
 * 5. Gamut. If the target is outside sRGB, chroma is reduced (hue and
 *    lightness held) until it fits. Channels are never clipped.
 */

import { inGamut, linearToSrgb, oklabToLinearRgb, srgbToLinear, srgbToOklab } from './oklab.js';

export type Rgb8 = readonly [number, number, number];

export interface DarkOptions {
  /** Dark page background; pure white maps exactly to it. */
  bg: Rgb8;
  /** Dark page foreground; pure black maps exactly to it. */
  fg: Rgb8;
  /** Enable the vivid-color strategy (default true). */
  vivid?: boolean;
  /** Chroma at which the vivid pull starts (default 0.05). */
  vividChromaStart?: number;
  /** Chroma at which the vivid pull is complete (default 0.15). */
  vividChromaFull?: number;
  /** Lightness a fully vivid, very light color is sent to (default 0.45). */
  vividLow?: number;
  /** Lightness a fully vivid, very dark color is sent to (default 0.8). */
  vividHigh?: number;
}

export const DEFAULT_BG: Rgb8 = [0x0d, 0x11, 0x17];
export const DEFAULT_FG: Rgb8 = [0xf0, 0xf6, 0xfc];

export interface DarkTransform {
  readonly options: Required<DarkOptions>;
  /** Map an 8-bit sRGB color. */
  rgb8(r: number, g: number, b: number): [number, number, number];
  /** Map an encoded sRGB color given as floats in 0..1; returns floats in 0..1. */
  rgb(r: number, g: number, b: number): [number, number, number];
}

/** Input lightness below which chroma is progressively damped. */
const DARK_CHROMA_FADE = 0.2;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function createDarkTransform(opts: Partial<DarkOptions> = {}): DarkTransform {
  const options: Required<DarkOptions> = {
    bg: opts.bg ?? DEFAULT_BG,
    fg: opts.fg ?? DEFAULT_FG,
    vivid: opts.vivid ?? true,
    vividChromaStart: opts.vividChromaStart ?? 0.05,
    vividChromaFull: opts.vividChromaFull ?? 0.15,
    vividLow: opts.vividLow ?? 0.45,
    vividHigh: opts.vividHigh ?? 0.8,
  };
  const bg = options.bg.map((v) => v / 255) as [number, number, number];
  const fg = options.fg.map((v) => v / 255) as [number, number, number];
  const labBg = srgbToOklab(bg[0], bg[1], bg[2]);
  const labFg = srgbToOklab(fg[0], fg[1], fg[2]);
  const lightnessSpan = labFg.L - labBg.L;
  // The vivid band never reaches outside the bg..fg range, whatever colors the
  // user picked, and collapses gracefully if bg and fg are close together.
  const bandLow = Math.min(Math.max(options.vividLow, Math.min(labBg.L, labFg.L)), 1);
  const bandHigh = Math.max(Math.min(options.vividHigh, Math.max(labBg.L, labFg.L)), 0);

  /** Neutral axis: encoded gray g -> encoded color on the fg..bg line. */
  const neutral = (g: number): [number, number, number] => [
    fg[0] + (bg[0] - fg[0]) * g,
    fg[1] + (bg[1] - fg[1]) * g,
    fg[2] + (bg[2] - fg[2]) * g,
  ];

  const rgb = (r: number, g: number, b: number): [number, number, number] => {
    if (r === g && g === b) return neutral(clamp01(r));

    const lab = srgbToOklab(r, g, b);
    const L = clamp01(lab.L);
    // OKLab overstates chroma next to black (the cube root is infinitely steep
    // at zero), so an invisible one-step channel difference in a near-black
    // pixel would turn into a visible tint once it is flipped to near-white.
    // Fade chroma in over the darkest lightness range to keep dark noise
    // (JPEG artifacts, dithering) from being amplified.
    const damp = smoothstep(0, DARK_CHROMA_FADE, L);
    lab.a *= damp;
    lab.b *= damp;
    const gray = linearToSrgb(L * L * L);
    const n = neutral(gray);
    const labN = srgbToOklab(n[0], n[1], n[2]);

    let targetL = labN.L;
    if (options.vivid) {
      const c = Math.hypot(lab.a, lab.b);
      const pull = smoothstep(options.vividChromaStart, options.vividChromaFull, c);
      if (pull > 0 && lightnessSpan !== 0) {
        // t is 1 where the input was black, 0 where it was white.
        const t = (labN.L - labBg.L) / lightnessSpan;
        const vividL = bandLow + (bandHigh - bandLow) * t;
        targetL += pull * (vividL - targetL);
      }
    }

    // Gamut mapping: scale the original a/b by k in 0..1, keeping lightness,
    // hue and the neutral tint. k = 1 is tried first; otherwise bisect.
    let lin = oklabToLinearRgb(targetL, labN.a + lab.a, labN.b + lab.b);
    if (!inGamut(lin)) {
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 24; i++) {
        const k = (lo + hi) / 2;
        if (inGamut(oklabToLinearRgb(targetL, labN.a + k * lab.a, labN.b + k * lab.b))) lo = k;
        else hi = k;
      }
      lin = oklabToLinearRgb(targetL, labN.a + lo * lab.a, labN.b + lo * lab.b);
      // Only reachable if the tint itself is out of gamut at this lightness
      // (exotic --bg/--fg): fall back to the untinted gray.
      if (!inGamut(lin)) lin = oklabToLinearRgb(targetL, 0, 0);
    }
    return [
      linearToSrgb(clamp01(lin.r)),
      linearToSrgb(clamp01(lin.g)),
      linearToSrgb(clamp01(lin.b)),
    ];
  };

  const rgb8 = (r: number, g: number, b: number): [number, number, number] => {
    const out = rgb(r / 255, g / 255, b / 255);
    return [Math.round(out[0] * 255), Math.round(out[1] * 255), Math.round(out[2] * 255)];
  };

  return { options, rgb, rgb8 };
}

/** Linear-light value of an encoded channel; re-exported for callers that blend. */
export { srgbToLinear };
