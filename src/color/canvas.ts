/**
 * The tone of ink on a transparent canvas (SPEC 4.3, "Ink on a transparent
 * canvas").
 *
 * The dark variant follows the operating system, the page does not have to: a
 * reader with a dark OS and a light GitHub theme sees the variant on white.
 * An opaque variant brings its own background; on a transparent canvas the
 * page shows through, and ink turned to `--fg` is gone on a white page. So
 * ink that stands on the canvas takes a tone between two limits, both given
 * as contrast against `--bg`:
 *
 *   top    the lightest tone that still has WHITE_CONTRAST on a white page
 *   knee   KNEE_SHARE of it: tones up to here are dark enough already and
 *          stay as they are
 *
 * The tones above the knee, up to that of pure black, are compressed into
 * [knee, top] on the axis of the logarithm of the contrast: continuous and
 * strictly monotonic. With the default colors that is 4.5:1 to 6.2:1.
 *
 * A gray slides along the line between its normal tone and `--bg`. Colored
 * ink does not get grayer: its own color (without the white part, which is
 * paper) is lifted to the luminance the new tone asks for, so brown stays
 * brown and navy stays blue.
 *
 * A vivid color that reads on the dark page keeps its color in the base
 * mapping, apart from the paper in it. Such a color was not lightened, and it
 * is no weaker on white than it was in the original; it is not darkened
 * either (`keepsVivid`). The uniform color function has no kept colors: there
 * every tone is compressed by the same rule, which keeps a scale in order.
 *
 * Where no tone can satisfy both pages, white comes first: on a lighter
 * `--bg` the top, and with it the contrast there, goes down. When it falls
 * below MIN_TOP, `--bg` is not a dark page any more and nothing is changed.
 */

import {
  encodedLuminance,
  LIFT_CONTRAST,
  LIFT_MARGIN,
  liftToLuminance,
  VIVID_FROM,
  VIVID_FULL,
} from './base.js';
import { linearToSrgb, srgbToLinear } from './oklab.js';
import type { Rgb8 } from './transform.js';

/** Contrast the lightest tone keeps on a white page: 3:1 after rounding to 8 bits. */
export const WHITE_CONTRAST = 3.05;
/**
 * The knee as a share of the top. With the default `--bg` it lies where the
 * base mapping stops lifting a vivid color, so that such a color stays put.
 */
export const KNEE_SHARE = 0.7305;
/** Below this contrast against `--bg` the lightest tone would not be visible there. */
export const MIN_TOP = 1.5;
/** Share of hue in what is not white from which ink is colored, and fully so. */
const COLORED_FROM = 0.03;
const COLORED_FULL = 0.12;
/** A tone this much above the knee has moved to its own color completely. */
const COLOR_FADE = 1.2;

/** Luminance of the lightest color with 3:1 on a white page. */
const READS_ON_WHITE = 1.05 / 3 - 0.05;
/** Two 8-bit colors this close are the same but for rounding. */
const ROUNDING = 1.01 / 255;

type Rgb = readonly [number, number, number];

export interface CanvasTone {
  /** Contrast against `--bg` up to which a tone is not changed. */
  readonly knee: number;
  /** Contrast against `--bg` of the lightest tone. */
  readonly top: number;
  /**
   * The canvas tone of an 8-bit color `src` whose normal dark tone is `out`.
   * `keepsVivid`: `out` comes from the base mapping, which leaves a vivid
   * color as it is; such a color is not made darker than it was.
   */
  rgb8(src: Rgb8, out: Rgb8, keepsVivid: boolean): [number, number, number];
}

const smoothstep = (from: number, to: number, v: number) => {
  const x = Math.min(1, Math.max(0, (v - from) / (to - from)));
  return x * x * (3 - 2 * x);
};
const luminanceOf = (c: Rgb) => encodedLuminance(c[0], c[1], c[2]);

/** The color on the way from the dark `from` to `to` whose luminance is `goal`. */
export function between(from: Rgb, to: Rgb, goal: number): Rgb {
  let lo = 0;
  let hi = 1;
  const at = (t: number): Rgb => [
    from[0] + (to[0] - from[0]) * t,
    from[1] + (to[1] - from[1]) * t,
    from[2] + (to[2] - from[2]) * t,
  ];
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (luminanceOf(at(mid)) < goal) lo = mid;
    else hi = mid;
  }
  return at(hi);
}

/** Does an 8-bit color lie on the line from `from` to `to`, up to rounding? */
export function isBetween(color: Rgb, from: Rgb, to: Rgb): boolean {
  const line = between(from, to, luminanceOf(color));
  return line.every((v, c) => Math.abs(v - (color[c] as number)) <= ROUNDING);
}

/** The canvas tones for a pair of page colors, or null when they need none. */
export function createCanvasTone(bg8: Rgb8, fg8: Rgb8): CanvasTone | null {
  const bg = [bg8[0] / 255, bg8[1] / 255, bg8[2] / 255] as const;
  const fg = [fg8[0] / 255, fg8[1] / 255, fg8[2] / 255] as const;
  const page = luminanceOf(bg) + 0.05;
  const lift = LIFT_CONTRAST + LIFT_MARGIN;
  /** Luminance of the lightest tone. */
  const lightest = 1.05 / WHITE_CONTRAST - 0.05;
  const top = (lightest + 0.05) / page;
  const knee = Math.min(lift, KNEE_SHARE * top);
  // The lightest normal tone: black turned into `--fg`, or a color lifted to
  // read on `--bg`.
  const high = Math.max((luminanceOf(fg) + 0.05) / page, lift);
  if (top < MIN_TOP || high <= top) return null;
  const logKnee = Math.log(knee);
  const slope = (Math.log(top) - logKnee) / (Math.log(high) - logKnee);

  /** `color` blended toward `--bg` until its luminance is `goal`. */
  const lowered = (color: Rgb, goal: number): Rgb => between(bg, color, goal);

  const rgb = (src: Rgb, out: Rgb, keepsVivid: boolean): Rgb => {
    const normal = luminanceOf(out);
    const contrast = (normal + 0.05) / page;
    if (contrast <= knee) return out;
    const above = Math.log(Math.min(contrast, high)) - logKnee;
    let goal = Math.exp(logKnee + slope * above) * page - 0.05;
    const white = Math.min(src[0], src[1], src[2]);
    /** Share of hue in what is not white, as in the base mapping. */
    const hue = white >= 1 ? 0 : (Math.max(src[0], src[1], src[2]) - white) / (1 - white);
    if (keepsVivid) {
      // One that has 3:1 on white as it is, but barely, gets the margin for
      // the rounding to 8 bits.
      const source = luminanceOf(src);
      const own = Math.min(normal, source <= READS_ON_WHITE ? Math.min(source, lightest) : source);
      if (own > goal) goal += (own - goal) * smoothstep(VIVID_FROM, VIVID_FULL, hue);
    }
    if (goal >= normal) return out;
    // A gray lies on the line from `--bg` to `--fg`, up to rounding. Taking
    // the new tone from that line itself keeps the grays in order, step by step.
    const gray = lowered(isBetween(out, bg, fg) ? fg : out, goal);
    const colored =
      smoothstep(COLORED_FROM, COLORED_FULL, hue) * smoothstep(1, COLOR_FADE, contrast / knee);
    if (colored <= 0) return gray;
    const paper = [white * (1 - bg[0]), white * (1 - bg[1]), white * (1 - bg[2])] as const;
    const ink = [src[0] - paper[0], src[1] - paper[1], src[2] - paper[2]] as const;
    const own =
      luminanceOf(ink) > goal ? lowered(ink, goal) : liftToLuminance(ink[0], ink[1], ink[2], goal);
    // Both have the luminance `goal`; so has their blend in linear light.
    const blend = (c: 0 | 1 | 2) =>
      linearToSrgb(
        srgbToLinear(gray[c]) + (srgbToLinear(own[c]) - srgbToLinear(gray[c])) * colored,
      );
    return [blend(0), blend(1), blend(2)];
  };

  return {
    knee,
    top,
    rgb8(src, out, keepsVivid) {
      const from = [out[0] / 255, out[1] / 255, out[2] / 255] as const;
      const to = rgb([src[0] / 255, src[1] / 255, src[2] / 255], from, keepsVivid);
      return [Math.round(to[0] * 255), Math.round(to[1] * 255), Math.round(to[2] * 255)];
    },
  };
}
