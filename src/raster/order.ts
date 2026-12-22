/**
 * The order guard (SPEC 4.3): a color scale must come out in the same order
 * or in exactly the reverse order, never folded.
 *
 * A scale is a ramp: a chain of similar colors whose lightness runs in one
 * direction, such as the cells of a heatmap, the bands of a contour plot or a
 * continuous legend. A transform that keeps part of it and maps the rest (or
 * lifts its dark end past its middle) makes a middle value the lightest one,
 * and the reader gets the data wrong.
 *
 * The ramps are found in the original, in the colors of its smooth areas:
 *
 * 1. Smooth pixels (no visible step to a neighbor) that lie inside a smooth
 *    area are gathered by color. Thin strokes and anti-aliased edges are never
 *    smooth, so text and lines do not take part.
 * 2. Similar colors are merged into tones. A flat cell gives one tone, a
 *    continuous gradient a row of them.
 * 3. Two tones are linked when one is clearly lighter than the other, they are
 *    close, they differ in lightness more than in hue (the next step of a
 *    scale, not another color of a categorical palette) and they lie side by
 *    side in the image, as the cells of a heatmap and the bands of a legend
 *    do. Shades of one color that are spread over a diagram are not linked.
 * 4. A ramp is a chain of such links that runs straight and evenly through
 *    color space (a scale is a smooth curve; a set of pastel boxes or series
 *    colors zigzags), has at least `tones` tones and spans a real range of
 *    lightness.
 *
 * Then the same pixels are looked up in the variant. Along the links of a
 * ramp the lightness must rise everywhere or fall everywhere. A ramp with a
 * link that clearly rises and another that clearly falls is out of order, and
 * so is one with a tone whose pixels came out in clearly different
 * lightnesses (some cells kept, others mapped).
 *
 * The paper is no tone of a ramp: a gradient mark that is kept whole stands on
 * the paper, it does not continue into it.
 */

import { srgb8ToOklab } from '../color/oklab.js';
import type { Rgb8 } from '../color/transform.js';
import { depthInside } from './morph.js';
import type { RgbaImage } from './pixels.js';
import type { RegionPlan } from './regions.js';

export const ORDER = {
  /** Largest channel difference to a neighbor of a smooth pixel. */
  smooth: 8,
  /** A pixel takes part when it lies this deep inside a smooth area. */
  depth: 2,
  /** Smallest number of pixels of a tone, and its smallest share of the image. */
  tonePixels: 48,
  toneShare: 0.0003,
  /** Colors within this OKLab distance are one tone. */
  merge: 0.025,
  /** At most this many tones are examined: the largest ones. */
  maxTones: 64,
  /** A link needs this much difference in OKLab lightness... */
  minStep: 0.02,
  /** ...at most this OKLab distance... */
  maxStep: 0.23,
  /** ...and a hue and chroma difference of at most `hueSlope * lightness + hueSlack`. */
  hueSlope: 1.6,
  hueSlack: 0.02,
  /** ...a hue difference of at most this many degrees, between two tones this colorful... */
  hueTurn: 60,
  hueChroma: 0.04,
  /**
   * ...and the two tones lie side by side: at least `contact` pixels of one
   * have the other within this many pixels (a share of the square root of the
   * image area, within limits), across a gap or an outline.
   */
  reach: 1 / 60,
  reachMin: 8,
  reachMax: 24,
  contact: 6,
  /** Consecutive links of a ramp turn by at most this angle (cosine of 70 degrees)... */
  turn: 0.342,
  /** ...and differ in length by at most this factor. */
  stretch: 3,
  /** A ramp has at least this many tones... */
  tones: 4,
  /** ...and spans at least this much OKLab lightness. */
  span: 0.25,
  /**
   * Lightness of the variant is compared as the cube root of the relative
   * luminance. A step against the direction of a ramp counts from here...
   */
  reversal: 0.02,
  /** ...and a tone is rendered in two ways when its pixels spread this far. */
  spread: 0.15,
  /** The paper: the largest tone, when it holds this share of the image. It is no part of a ramp. */
  paperShare: 0.1,
} as const;

export interface ColorOrder {
  /** Ramps found in the original. */
  ramps: number;
  /** Tones of the longest ramp. */
  steps: number;
  /**
   * Whether a ramp lost its order: the variant rises along one part of it and
   * falls along another, or shows one of its tones in two ways.
   */
  scrambled: boolean;
}

// Linear-light value of every 8-bit sRGB channel value.
const LINEAR = new Float64Array(256);
for (let v = 0; v < 256; v++) {
  const c = v / 255;
  LINEAR[v] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const luminance = (r: number, g: number, b: number) =>
  0.2126 * (LINEAR[r] as number) + 0.7152 * (LINEAR[g] as number) + 0.0722 * (LINEAR[b] as number);

/** RGB of every pixel, the image composited over `page` in encoded sRGB. */
function composite(image: RgbaImage, page: Rgb8): Uint8Array {
  const { data } = image;
  const n = image.width * image.height;
  const out = new Uint8Array(n * 3);
  for (let i = 0, p = 0, q = 0; i < n; i++, p += 4, q += 3) {
    const a = data[p + 3] as number;
    if (a === 255) {
      out[q] = data[p] as number;
      out[q + 1] = data[p + 1] as number;
      out[q + 2] = data[p + 2] as number;
    } else {
      out[q] = Math.round(((data[p] as number) * a + page[0] * (255 - a)) / 255);
      out[q + 1] = Math.round(((data[p + 1] as number) * a + page[1] * (255 - a)) / 255);
      out[q + 2] = Math.round(((data[p + 2] as number) * a + page[2] * (255 - a)) / 255);
    }
  }
  return out;
}

interface Tone {
  /** Place among the tones by size: the value in the tone map, minus 1. */
  place: number;
  rgb: [number, number, number];
  mass: number;
  L: number;
  a: number;
  b: number;
  /** Mean lightness in the variant, and the 10th and 90th percentile. */
  out: number;
  low: number;
  high: number;
}

/**
 * Development aid: when given, the tones of every ramp are stored here, each
 * ramp from its darkest tone to its lightest.
 */
export interface OrderInspection {
  ramps?: {
    /** The tone in the original, as `#rrggbb`. */
    color: string;
    /** Mean lightness (cube root of the relative luminance) in the variant. */
    out: number;
  }[][];
  /** Links through which a ramp rises on one side and falls on the other. */
  broken?: { from: string; to: string; step: number }[];
}

const HUE_TURN = Math.cos((ORDER.hueTurn * Math.PI) / 180);

const hex = (rgb: readonly number[]) =>
  '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');

const NONE: ColorOrder = { ramps: 0, steps: 0, scrambled: false };

/** Resolution of the lightness histogram of a tone. */
const LEVELS = 256;

/**
 * Find the color ramps of `before` (on `lightPage`) and say whether `after`
 * (on `darkPage`) shows them in order. Both images have the same size. Pixels
 * marked in `ignore` take no part: pictures, and pixels the transform colors
 * on purpose (suppressed shadows, the fringe of a kept region).
 */
export function measureColorOrder(
  before: RgbaImage,
  after: RgbaImage,
  lightPage: Rgb8,
  darkPage: Rgb8,
  ignore?: Uint8Array,
  inspect?: OrderInspection,
): ColorOrder {
  const { width, height } = before;
  if (after.width !== width || after.height !== height) {
    throw new Error('order guard: images differ in size');
  }
  const n = width * height;
  const from = composite(before, lightPage);
  const to = composite(after, darkPage);

  // 1. Smooth pixels well inside a smooth area.
  const smooth = new Uint8Array(n);
  const alpha = before.data;
  const near = (p: number, q: number): boolean =>
    Math.abs((from[p] as number) - (from[q] as number)) <= ORDER.smooth &&
    Math.abs((from[p + 1] as number) - (from[q + 1] as number)) <= ORDER.smooth &&
    Math.abs((from[p + 2] as number) - (from[q + 2] as number)) <= ORDER.smooth;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if ((alpha[i * 4 + 3] as number) < 128 || (ignore && ignore[i])) continue;
      const p = i * 3;
      if (x > 0 && ((alpha[i * 4 - 1] as number) < 128 || !near(p, p - 3))) continue;
      if (x + 1 < width && ((alpha[i * 4 + 7] as number) < 128 || !near(p, p + 3))) continue;
      if (y > 0 && ((alpha[(i - width) * 4 + 3] as number) < 128 || !near(p, p - width * 3)))
        continue;
      if (
        y + 1 < height &&
        ((alpha[(i + width) * 4 + 3] as number) < 128 || !near(p, p + width * 3))
      )
        continue;
      smooth[i] = 1;
    }
  }
  const depth = depthInside(smooth, width, height, ORDER.depth);

  // 2. Their colors, in bins of 5 bits per channel, merged into tones.
  const count = new Uint32Array(32768);
  const sums = new Float64Array(32768 * 3);
  let any = false;
  for (let i = 0; i < n; i++) {
    if ((depth[i] as number) < ORDER.depth) continue;
    const p = i * 3;
    const r = from[p] as number;
    const g = from[p + 1] as number;
    const b = from[p + 2] as number;
    const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    count[bin]!++;
    sums[bin * 3]! += r;
    sums[bin * 3 + 1]! += g;
    sums[bin * 3 + 2]! += b;
    any = true;
  }
  if (!any) return NONE;
  const tonePixels = Math.max(ORDER.tonePixels, n * ORDER.toneShare);
  let bins: number[] = [];
  for (let bin = 0; bin < 32768; bin++) if ((count[bin] as number) >= 4) bins.push(bin);
  bins.sort((x, y) => (count[y] as number) - (count[x] as number) || x - y);
  bins = bins.slice(0, 2048);
  const lab = new Float64Array(bins.length * 3);
  bins.forEach((bin, k) => {
    const m = count[bin] as number;
    const c = srgb8ToOklab(
      Math.round((sums[bin * 3] as number) / m),
      Math.round((sums[bin * 3 + 1] as number) / m),
      Math.round((sums[bin * 3 + 2] as number) / m),
    );
    lab[k * 3] = c.L;
    lab[k * 3 + 1] = c.a;
    lab[k * 3 + 2] = c.b;
  });
  /** Tone of every bin, or -1. */
  const toneOf = new Int32Array(32768).fill(-1);
  const masses: number[] = [];
  const colors: [number, number, number][] = [];
  for (let k = 0; k < bins.length; k++) {
    if ((toneOf[bins[k] as number] as number) >= 0) continue;
    const id = masses.length;
    let mass = 0;
    let r = 0;
    let g = 0;
    let b = 0;
    for (let j = k; j < bins.length; j++) {
      const bin = bins[j] as number;
      if ((toneOf[bin] as number) >= 0) continue;
      if (
        Math.hypot(
          (lab[k * 3] as number) - (lab[j * 3] as number),
          (lab[k * 3 + 1] as number) - (lab[j * 3 + 1] as number),
          (lab[k * 3 + 2] as number) - (lab[j * 3 + 2] as number),
        ) > ORDER.merge
      )
        continue;
      toneOf[bin] = id;
      mass += count[bin] as number;
      r += sums[bin * 3] as number;
      g += sums[bin * 3 + 1] as number;
      b += sums[bin * 3 + 2] as number;
    }
    masses.push(mass);
    colors.push([Math.round(r / mass), Math.round(g / mass), Math.round(b / mass)]);
  }
  // The tones that count, largest first, and their place in the list.
  const order = masses
    .map((mass, id) => ({ mass, id }))
    .filter((t) => t.mass >= tonePixels)
    .sort((x, y) => y.mass - x.mass || x.id - y.id)
    .slice(0, ORDER.maxTones);
  if (order.length < ORDER.tones) return NONE;
  const place = new Int32Array(masses.length).fill(-1);
  order.forEach((t, k) => (place[t.id] = k));

  // 3. What the variant shows for every tone.
  const total = new Float64Array(order.length);
  const levels = new Uint32Array(order.length * LEVELS);
  /** Place of the tone of every pixel that has one, plus 1. */
  const toneAt = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if ((depth[i] as number) < ORDER.depth) continue;
    const p = i * 3;
    const r = from[p] as number;
    const g = from[p + 1] as number;
    const b = from[p + 2] as number;
    const tone = toneOf[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)] as number;
    const k = tone < 0 ? -1 : (place[tone] as number);
    if (k < 0) continue;
    toneAt[i] = k + 1;
    const r1 = to[p] as number;
    const g1 = to[p + 1] as number;
    const b1 = to[p + 2] as number;
    const lightness = Math.cbrt(luminance(r1, g1, b1));
    total[k]! += lightness;
    levels[k * LEVELS + Math.min(LEVELS - 1, Math.floor(lightness * LEVELS))]!++;
  }
  const tones: Tone[] = order
    .map((t, k) => {
      const c = srgb8ToOklab(...(colors[t.id] as [number, number, number]));
      let seen = 0;
      let low = -1;
      let high = LEVELS - 1;
      for (let v = 0; v < LEVELS; v++) {
        seen += levels[k * LEVELS + v] as number;
        if (low < 0 && seen >= t.mass * 0.1) low = v;
        if (seen >= t.mass * 0.9) {
          high = v;
          break;
        }
      }
      return {
        place: k,
        rgb: colors[t.id] as [number, number, number],
        mass: t.mass,
        L: c.L,
        a: c.a,
        b: c.b,
        out: (total[k] as number) / t.mass,
        low: low / LEVELS,
        high: (high + 1) / LEVELS,
      };
    })
    .sort((x, y) => x.L - y.L);
  const largest = tones.reduce((best, t) => (t.mass > best.mass ? t : best));
  const paper = largest.mass >= n * ORDER.paperShare ? largest : null;

  // Which tones lie side by side: from every pixel of a tone, look right and
  // down for the next tone within reach.
  const size = order.length;
  const contact = new Uint32Array(size * size);
  const reach = Math.min(
    ORDER.reachMax,
    Math.max(ORDER.reachMin, Math.round(Math.sqrt(n) * ORDER.reach)),
  );
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const own = toneAt[i] as number;
      if (!own) continue;
      for (let k = 1; k <= reach && x + k < width; k++) {
        const other = toneAt[i + k] as number;
        if (!other) continue;
        if (other !== own) contact[(own - 1) * size + other - 1]!++;
        break;
      }
      for (let k = 1; k <= reach && y + k < height; k++) {
        const other = toneAt[i + k * width] as number;
        if (!other) continue;
        if (other !== own) contact[(own - 1) * size + other - 1]!++;
        break;
      }
    }
  }
  const touching = (s: Tone, t: Tone): boolean =>
    (contact[s.place * size + t.place] as number) + (contact[t.place * size + s.place] as number) >=
    ORDER.contact;

  /**
   * Whether a tone too close to one of the two to be a step of its own lies
   * between them, in lightness and on the image. A continuous gradient leaves
   * such slivers between its tones; they must not cut the ramp in two.
   */
  const bridged = (i: number, j: number): boolean => {
    const s = tones[i] as Tone;
    const t = tones[j] as Tone;
    for (let k = i + 1; k < j; k++) {
      const u = tones[k] as Tone;
      if (u === paper || (u.L - s.L >= ORDER.minStep && t.L - u.L >= ORDER.minStep)) continue;
      if (touching(s, u) && touching(u, t)) return true;
    }
    return false;
  };

  // 4. Links, darker tone first.
  interface Link {
    from: number;
    to: number;
    d: [number, number, number];
    length: number;
    /** Lightness step in the variant: positive when the lighter tone stays lighter. */
    step: number;
  }
  const links: Link[] = [];
  for (let i = 0; i < tones.length; i++) {
    const s = tones[i] as Tone;
    if (s === paper) continue;
    const sC = Math.hypot(s.a, s.b);
    for (let j = i + 1; j < tones.length; j++) {
      const t = tones[j] as Tone;
      if (t === paper) continue;
      const dL = t.L - s.L;
      if (dL < ORDER.minStep) continue;
      const dC = Math.hypot(t.a - s.a, t.b - s.b);
      const length = Math.hypot(dL, dC);
      if (length > ORDER.maxStep || dC > ORDER.hueSlope * dL + ORDER.hueSlack) continue;
      const tC = Math.hypot(t.a, t.b);
      if (sC >= ORDER.hueChroma && tC >= ORDER.hueChroma) {
        const cos = (s.a * t.a + s.b * t.b) / (sC * tC);
        if (cos < HUE_TURN) continue;
      }
      if (!touching(s, t) && !bridged(i, j)) continue;
      links.push({ from: i, to: j, d: [dL, t.a - s.a, t.b - s.b], length, step: t.out - s.out });
    }
  }
  if (links.length < ORDER.tones - 1) return NONE;
  const follows = (first: Link, second: Link): boolean => {
    const longer = Math.max(first.length, second.length);
    const shorter = Math.min(first.length, second.length);
    if (longer > shorter * ORDER.stretch) return false;
    const dot = first.d[0] * second.d[0] + first.d[1] * second.d[1] + first.d[2] * second.d[2];
    return dot >= ORDER.turn * first.length * second.length;
  };

  // 5. Chains. For every link: the longest chain that ends with it and the
  // longest that starts with it, in tones, and the darkest and lightest tone
  // they reach; the same for chains that hold a link rising in the variant,
  // and for chains that hold a falling one (0 tones when there is none).
  // A chain that ends with a link and one that starts with it are one chain.
  const ANY = 0;
  const RISING = 1;
  const FALLING = 2;
  const m = links.length;
  const endsWith = new Int32Array(m * 3);
  const startsWith = new Int32Array(m * 3);
  const darkest = new Float64Array(m * 3);
  const lightest = new Float64Array(m * 3);
  links.forEach((link, e) => {
    const kinds = [true, link.step >= ORDER.reversal, link.step <= -ORDER.reversal];
    for (let kind = 0; kind < 3; kind++) {
      endsWith[e * 3 + kind] = startsWith[e * 3 + kind] = kinds[kind] ? 2 : 0;
      darkest[e * 3 + kind] = (tones[link.from] as Tone).L;
      lightest[e * 3 + kind] = (tones[link.to] as Tone).L;
    }
  });
  const startingAt: number[][] = tones.map(() => []);
  links.forEach((link, e) => (startingAt[link.from] as number[]).push(e));
  /** Whether link `e` is of `kind` itself. */
  const is = (e: number, kind: number): boolean => {
    const step = (links[e] as Link).step;
    return kind === ANY || (kind === RISING ? step >= ORDER.reversal : step <= -ORDER.reversal);
  };
  // Links are ordered by their darker tone, so every link that can precede
  // one comes before it.
  for (let e = 0; e < m; e++) {
    const link = links[e] as Link;
    for (const f of startingAt[link.to] as number[]) {
      if (!follows(link, links[f] as Link)) continue;
      for (let kind = 0; kind < 3; kind++) {
        // The chain so far holds such a link, or the new link is one.
        const source = (endsWith[e * 3 + kind] as number) > 0 ? kind : is(f, kind) ? ANY : -1;
        if (source < 0) continue;
        const length = (endsWith[e * 3 + source] as number) + 1;
        if (length > (endsWith[f * 3 + kind] as number)) endsWith[f * 3 + kind] = length;
        if ((darkest[e * 3 + source] as number) < (darkest[f * 3 + kind] as number))
          darkest[f * 3 + kind] = darkest[e * 3 + source] as number;
      }
    }
  }
  for (let e = m - 1; e >= 0; e--) {
    const link = links[e] as Link;
    for (const f of startingAt[link.to] as number[]) {
      if (!follows(link, links[f] as Link)) continue;
      for (let kind = 0; kind < 3; kind++) {
        const source = (startsWith[f * 3 + kind] as number) > 0 ? kind : is(e, kind) ? ANY : -1;
        if (source < 0) continue;
        const length = (startsWith[f * 3 + source] as number) + 1;
        if (length > (startsWith[e * 3 + kind] as number)) startsWith[e * 3 + kind] = length;
        if ((lightest[f * 3 + source] as number) > (lightest[e * 3 + kind] as number))
          lightest[e * 3 + kind] = lightest[f * 3 + source] as number;
      }
    }
  }
  /** Tones of the longest ramp through link `e` with `first` before it and `second` after. */
  const ramp = (e: number, first: number, second: number): number => {
    const a = endsWith[e * 3 + first] as number;
    const b = startsWith[e * 3 + second] as number;
    if (a === 0 || b === 0 || a + b - 2 < ORDER.tones) return 0;
    if ((lightest[e * 3 + second] as number) - (darkest[e * 3 + first] as number) < ORDER.span)
      return 0;
    return a + b - 2;
  };

  // 6. The verdict. A ramp is out of order when it rises in one place and
  // falls in another, or when one of its tones came out in two ways.
  let steps = 0;
  let scrambled = false;
  const inRamp = new Uint8Array(tones.length);
  const parent = tones.map((_, k) => k);
  const find = (k: number): number => {
    while (parent[k] !== k) k = parent[k] = parent[parent[k] as number] as number;
    return k;
  };
  for (let e = 0; e < m; e++) {
    const length = ramp(e, ANY, ANY);
    if (length === 0) continue;
    const link = links[e] as Link;
    if (length > steps) steps = length;
    inRamp[link.from] = inRamp[link.to] = 1;
    parent[find(link.from)] = find(link.to);
    if (ramp(e, RISING, FALLING) > 0 || ramp(e, FALLING, RISING) > 0) {
      scrambled = true;
      if (inspect) {
        (inspect.broken ??= []).push({
          from: hex((tones[link.from] as Tone).rgb),
          to: hex((tones[link.to] as Tone).rgb),
          step: Math.round(link.step * 1000) / 1000,
        });
      }
    }
  }
  if (steps === 0) return NONE;
  let ramps = 0;
  tones.forEach((tone, k) => {
    if (!inRamp[k]) return;
    if (find(k) === k) ramps++;
    if (tone.high - tone.low >= ORDER.spread) scrambled = true;
  });
  if (inspect) {
    const byRoot = new Map<number, Tone[]>();
    tones.forEach((tone, k) => {
      if (!inRamp[k]) return;
      const root = find(k);
      byRoot.set(root, [...(byRoot.get(root) ?? []), tone]);
    });
    inspect.ramps = [...byRoot.values()].map((members) =>
      members.map((tone) => ({
        color: hex(tone.rgb),
        out: Math.round(tone.out * 1000) / 1000,
      })),
    );
  }
  return { ramps, steps, scrambled };
}

/**
 * The pixels of a region plan that say nothing about the order of a scale:
 * pictures and figures, which are kept whole whatever they show, and the
 * pixels the plan colors on purpose (suppressed shadows, the fringe of a kept
 * region). With `figures` false, figures do take part.
 */
export function unorderedPixels(plan: RegionPlan, figures = true): Uint8Array {
  const mask = new Uint8Array(plan.width * plan.height);
  for (let i = 0; i < mask.length; i++) {
    const kind = plan.kind[i] as number;
    if (kind === 2 || (figures && kind === 3)) mask[i] = 1;
  }
  for (let k = 0; k < plan.overrides; k++) mask[plan.overrideIndex[k] as number] = 1;
  return mask;
}
