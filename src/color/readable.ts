/**
 * Ink on a transparent canvas that reads on the dark page as it is (SPEC 4.3,
 * "Ink that already reads on the dark page").
 *
 * The transform inverts lightness. For ink that is too dark for the dark page
 * that is the point; for ink in the middle of the scale it is not: a
 * slate-blue wordmark with 7:1 on the dark page came out with 2.5:1. So on the
 * canvas, a color that has READS against `--bg` and is clearly visible on a
 * white page is not made darker than it needs to be:
 *
 * - Colored ink keeps its own color.
 * - Gray ink has a place among the grays: black ink next to it is the
 *   lightest, and the lighter a gray was, the darker it becomes. It keeps
 *   that place, but it does not go below about 4.5:1. The grays that would
 *   are squeezed into the little room right below the tone of the darkest of
 *   them (`floor`), in their order.
 *
 * Ink that is faint on a white page (grid lines, hairlines, the paper-white
 * parts of a picture) is meant to be faint and is inverted as before. Between
 * the two, and between gray and colored, the tones are blended, in linear
 * light: the blend of two colors that read then reads as well.
 *
 * The rule needs nothing but the color, so equal colors come out equal. It
 * says nothing about a light page beyond the original: a color that stays as
 * it is, is no weaker there than it was.
 */

import { encodedLuminance } from './base.js';
import { between, isBetween } from './canvas.js';
import { linearToSrgb, srgbToLinear } from './oklab.js';
import type { Rgb8 } from './transform.js';

export const READABLE = {
  /** Contrast against `--bg` from which ink reads on the dark page as it is. */
  reads: 4.5,
  /**
   * Colored ink moves to its own color from `nearly` to `reads` where that is
   * the lighter of the two, by `lighter` for all of the way...
   */
  nearly: 4.2,
  lighter: 0.25,
  /** ...and from `reads` to `amply` where the transform made it lighter still. */
  amply: 5,
  /** Contrast on a white page up to which ink is faint, and from which it is clearly visible. */
  faint: 1.6,
  clear: 2.1,
  /** Share of hue in what is not white up to which ink is gray, and from which it is colored. */
  gray: 0.1,
  colored: 0.25,
  /** The grays that would fall below the floor share this much of it, in their order. */
  room: 0.045,
} as const;

type Rgb = readonly [number, number, number];

export interface ReadableTone {
  /** Contrast against `--bg` that a gray which already reads does not fall clearly below. */
  readonly floor: number;
  /**
   * The tone of an 8-bit color `src` on the canvas when the transform made it
   * `out`; `out` itself when the rule has nothing to say about the color.
   */
  rgb8(src: Rgb8, out: Rgb8): [number, number, number];
}

const smoothstep = (from: number, to: number, v: number) => {
  const x = Math.min(1, Math.max(0, (v - from) / (to - from)));
  return x * x * (3 - 2 * x);
};
const luminanceOf = (c: Rgb) => encodedLuminance(c[0], c[1], c[2]);
const unit = (c: Rgb8): Rgb => [c[0] / 255, c[1] / 255, c[2] / 255];
/** `t` of the way from `a` to `b`, in linear light. */
const blend = (a: Rgb, b: Rgb, t: number): Rgb => {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const channel = (c: 0 | 1 | 2) =>
    linearToSrgb(srgbToLinear(a[c]) + (srgbToLinear(b[c]) - srgbToLinear(a[c])) * t);
  return [channel(0), channel(1), channel(2)];
};

/**
 * The rule for a pair of page colors. `toneOf` is what becomes of a gray on
 * the canvas without the rule; the floor comes from it: with a dim `--fg` the
 * darkest grays do not reach 4.5:1 themselves, and a lighter one must not
 * overtake them.
 */
export function createReadableTone(
  bg8: Rgb8,
  fg8: Rgb8,
  toneOf: (gray: Rgb8) => Rgb8,
): ReadableTone {
  const bg = unit(bg8);
  const fg = unit(fg8);
  const page = luminanceOf(bg) + 0.05;
  const contrastOf = (c: Rgb) => (luminanceOf(c) + 0.05) / page;
  /** The lightest gray that does not read on the dark page as it is. */
  let last = 0;
  while (last < 255 && contrastOf(unit([last + 1, last + 1, last + 1])) < READABLE.reads) last++;
  const floor = Math.min(READABLE.reads, contrastOf(unit(toneOf([last, last, last]))));

  const rgb = (src: Rgb, out: Rgb): Rgb => {
    const reads = contrastOf(src);
    if (reads < READABLE.nearly) return out;
    const clear = smoothstep(READABLE.faint, READABLE.clear, 1.05 / (reads * page));
    if (clear <= 0) return out;
    const contrast = contrastOf(out);
    const white = Math.min(src[0], src[1], src[2]);
    const hue = white >= 1 ? 0 : (Math.max(src[0], src[1], src[2]) - white) / (1 - white);
    const lighter = smoothstep(0, READABLE.lighter, reads - contrast);
    const own =
      reads < READABLE.reads
        ? smoothstep(READABLE.nearly, READABLE.reads, reads) * lighter
        : Math.max(lighter, smoothstep(READABLE.reads, READABLE.amply, reads));
    const colored = smoothstep(READABLE.gray, READABLE.colored, hue) * own;
    let gray = out;
    if (reads >= READABLE.reads && contrast < floor) {
      // As a gray: no darker than the floor, in the order of the grays. Taken
      // from the line of the grays itself, that is true step by step.
      const goal = (floor * (1 - READABLE.room) + READABLE.room * contrast) * page - 0.05;
      gray = isBetween(out, bg, fg) ? between(bg, fg, goal) : between(out, src, goal);
    }
    return blend(out, blend(gray, src, colored), clear);
  };

  return {
    floor,
    rgb8(src, out) {
      const from = unit(out);
      const to = rgb(unit(src), from);
      return to === from
        ? [out[0], out[1], out[2]]
        : [Math.round(to[0] * 255), Math.round(to[1] * 255), Math.round(to[2] * 255)];
    },
  };
}
