/**
 * Figures on a transparent canvas (SPEC 4.3, "Kept regions", 3): a mascot, an
 * emblem, a mark in several tones that reads on the dark page as it is.
 *
 * The transform works tone by tone. That is right for ink and paper and wrong
 * for a drawing: pupils turn white, faces gray. On a transparent canvas there
 * is no paper to find such a drawing on, but there is something better: the
 * original can be looked at on the dark page. A connected piece of visible
 * pixels is a figure, and is kept whole, when
 *
 * - it has several clearly different tones: groups of similar colors, far
 *   apart, each with a real share of the piece, or a gradient whose ends are
 *   clearly apart. Compression noise, blurred edges and slight gradients give
 *   neither, so a letter has one tone;
 * - at least half of its area reads on the dark page;
 * - it is not mostly light, and it is not a panel, which becomes a dark one: a
 *   box whose light ground reaches its rim. The ground lies along at least two
 *   sides of the box and goes on inside. The white belly of a mascot that is
 *   cut off below reaches one side; the light outline of a sticker follows all
 *   of them and has no inside;
 * - hardly any of its readable edges vanish there. The place of an edge counts
 *   as visible when something shows within a few pixels of it, more of them
 *   in a larger piece: a dark outline around a body that itself shows is not
 *   needed to read the figure;
 * - what shows of it is one body. Boxes joined by dark arrows are a connected
 *   piece too, and few of its edges are arrows, but without them the piece
 *   falls apart: it is a diagram.
 *
 * Two more rules look at the neighbors, because part of a whole is never kept
 * while the rest changes:
 *
 * - a piece that has a dark tone in common with a diagram next to it is one
 *   more box of that diagram;
 * - a piece in a row with others of its size, and mostly in their colors, is a
 *   letter of a word.
 */

import { relativeLuminance8, srgb8ToOklab } from '../color/oklab.js';
import type { Rgb8 } from '../color/transform.js';
import { CANVAS, hasCanvas } from './canvas.js';
import { luminance } from './guard.js';
import { distanceTo, labelComponents } from './morph.js';
import type { RgbaImage } from './pixels.js';

export const FIGURE = {
  /** Smallest piece that is looked at, in pixels, and its smallest number of readable edges. */
  area: 256,
  edges: 40,
  /** Contrast against the dark page from which a pixel reads there, and the share that has to. */
  reads: 3,
  readsShare: 0.5,
  /** Smallest channel (0..255) from which a color is light, and the largest share of those. */
  light: 180,
  lightShare: 0.5,
  /** A panel fills at least this share of its bounding box. */
  panelBox: 0.9,
  /**
   * Smallest channel (0..255) of a color of its ground, which does not stand
   * out on the light page either (`edge`). Lower than `light`: the ground may
   * be a pale gradient.
   */
  ground: 160,
  /** The ground lies along a side when it is within the reach of this share of its length. */
  groundSide: 0.5,
  /**
   * What lies within this share of the shorter side from the bounding box may
   * be a light outline; inside of that, the ground covers at least
   * `groundShare` of the piece.
   */
  groundRim: 0.08,
  groundShare: 0.1,
  /** Contrast from which an edge is readable on the light page... */
  edge: 1.8,
  /** ...and visible on the dark one, as a pixel is against the page itself. */
  visible: 1.5,
  /** Largest share of the readable edges that may vanish on the dark page. */
  lostShare: 0.1,
  /**
   * How far from its place an edge may show: this share of the square root of
   * the area of the piece, within limits (pixels).
   */
  reach: 0.03,
  reachMin: 3,
  reachMax: 16,
  /**
   * Share of what shows that has to hang together, across gaps of up to the
   * reach: the largest part.
   */
  oneBody: 0.8,
  /** Colors within this OKLab distance are one tone... */
  tone: 0.05,
  /** ...and clearly different from this distance. */
  apart: 0.12,
  /** One tone has at least this share of the piece, and so have those far from it, together. */
  second: 0.1,
  /**
   * A gradient has several tones from this OKLab distance between its ends:
   * along the axis on which the colors of the piece lie, without the outermost
   * tenth on either side. The noise of lossy letters stays below 0.08.
   */
  gradient: 0.1,
  gradientEnds: 0.1,
  /** At most this many colors of a piece are tried as the center of a tone. */
  centers: 160,
  /** A tone counts from this share of a piece; one that two pieces have in common, of each. */
  common: 0.03,
  /** A diagram has a say in pieces of up to this many times its size. */
  diagramSize: 4,
  /** Letters of a word: their heights differ by at most this factor... */
  letterHeight: 1.7,
  /** ...their middles, and the gap between them, by at most these shares of the height. */
  letterShift: 0.4,
  letterGap: 0.6,
  /** ...and this share of one has the colors of the others. */
  letterColors: 0.5,
} as const;

type Lab = readonly [number, number, number];
interface Tone {
  center: Lab;
  share: number;
  /** Does not read on the dark page. */
  dim: boolean;
}
/** The bounding box of a piece. */
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Colors {
  tones: Tone[];
  /** Has several clearly different tones. */
  several: boolean;
}

const distance = (a: Lab, b: Lab) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * The figures of an image: 1 for every pixel of one, 0 elsewhere. Null when
 * the image has no transparent canvas, or no figure on it.
 */
export function findFigures(image: RgbaImage, darkPage: Rgb8): Uint8Array | null {
  if (!hasCanvas(image)) return null;
  const { data, width, height } = image;
  const n = width * height;
  const visible = new Uint8Array(n);
  for (let i = 0; i < n; i++) if ((data[i * 4 + 3] as number) >= CANVAS.alpha) visible[i] = 1;
  const { labels, count, areas } = labelComponents(visible, width, height, 8);
  if (!areas.some((area, l) => l > 0 && area >= FIGURE.area)) return null;

  // What each piece looks like on the dark page.
  const onLight = luminance(image, [255, 255, 255]);
  const onDark = luminance(image, darkPage);
  const page = relativeLuminance8(darkPage[0], darkPage[1], darkPage[2]) + 0.05;
  const ratio = (y: Float32Array, i: number, j: number) => {
    const a = y[i] as number;
    const b = y[j] as number;
    return a > b ? a / b : b / a;
  };
  const shows = new Uint8Array(n);
  const edge = new Uint8Array(n);
  const reading = new Int32Array(count + 1);
  const light = new Int32Array(count + 1);
  const showing = new Int32Array(count + 1);
  const minX = new Int32Array(count + 1).fill(width);
  const maxX = new Int32Array(count + 1).fill(-1);
  const minY = new Int32Array(count + 1).fill(height);
  const maxY = new Int32Array(count + 1).fill(-1);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (x + 1 < width && ratio(onDark, i, i + 1) >= FIGURE.visible) edge[i] = edge[i + 1] = 1;
      if (y + 1 < height && ratio(onDark, i, i + width) >= FIGURE.visible)
        edge[i] = edge[i + width] = 1;
      const l = labels[i] as number;
      if (!l) continue;
      if (x < (minX[l] as number)) minX[l] = x;
      if (x > (maxX[l] as number)) maxX[l] = x;
      if (y < (minY[l] as number)) minY[l] = y;
      maxY[l] = y;
      const contrast = (onDark[i] as number) / page;
      if (contrast >= FIGURE.reads) reading[l]!++;
      if (contrast >= FIGURE.visible) {
        shows[i] = 1;
        showing[l]!++;
      }
      const p = i * 4;
      if (Math.min(data[p] as number, data[p + 1] as number, data[p + 2] as number) >= FIGURE.light)
        light[l]!++;
    }
  }
  /** Pieces that are large enough, read, and are not panels. */
  const candidate = new Uint8Array(count + 1);
  let any = false;
  for (let l = 1; l <= count; l++) {
    const area = areas[l] as number;
    if (
      area < FIGURE.area ||
      (reading[l] as number) < area * FIGURE.readsShare ||
      (light[l] as number) > area * FIGURE.lightShare
    )
      continue;
    candidate[l] = 1;
    any = true;
  }
  if (!any) return null;
  const colors = colorsOf(image, labels, candidate, page);
  const tones = (l: number) => (colors.get(l) as Colors).tones;
  const several = [...colors].filter(([, of]) => of.several).map(([l]) => l);
  if (several.length === 0) return null;

  // Which readable edges vanish, and whether what shows is one body.
  const reach = new Uint8Array(count + 1);
  for (const l of several)
    reach[l] = Math.min(
      FIGURE.reachMax,
      Math.max(FIGURE.reachMin, Math.round(FIGURE.reach * Math.sqrt(areas[l] as number))),
    );
  const toEdge = distanceTo(edge, width, height, FIGURE.reachMax + 1);
  const toShown = distanceTo(shows, width, height, FIGURE.reachMax);
  const edges = new Int32Array(count + 1);
  const lost = new Int32Array(count + 1);
  const examine = (i: number, j: number) => {
    const l = (labels[i] || labels[j]) as number;
    if (!reach[l] || ratio(onLight, i, j) < FIGURE.edge) return;
    edges[l]!++;
    if (Math.min(toEdge[i] as number, toEdge[j] as number) > (reach[l] as number)) lost[l]!++;
  };
  const joined = new Uint8Array(n);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (x + 1 < width) examine(i, i + 1);
      if (y + 1 < height) examine(i, i + width);
      const r = reach[labels[i] as number] as number;
      if (r && (toShown[i] as number) <= Math.ceil(r / 2)) joined[i] = 1;
    }
  }
  const bodies = labelComponents(joined, width, height, 8);
  const shown = new Int32Array(bodies.count + 1);
  const largest = new Int32Array(count + 1);
  for (let i = 0; i < n; i++) if (shows[i]) shown[bodies.labels[i] as number]!++;
  for (let i = 0; i < n; i++) {
    const body = bodies.labels[i] as number;
    if (body)
      largest[labels[i] as number] = Math.max(
        largest[labels[i] as number] as number,
        shown[body] as number,
      );
  }
  const falls = (l: number) =>
    (lost[l] as number) > (edges[l] as number) * FIGURE.lostShare ||
    (largest[l] as number) < (showing[l] as number) * FIGURE.oneBody;

  // The neighbors.
  const diagrams = several.filter(falls);
  const partOfDiagram = (l: number) =>
    diagrams.some(
      (d) =>
        (areas[d] as number) * FIGURE.diagramSize >= (areas[l] as number) &&
        tones(l).some((t) => t.dim && has(tones(d), t)),
    );
  const box = (l: number): Box => {
    const [x, y] = [minX[l] as number, minY[l] as number];
    return { x, y, w: (maxX[l] as number) - x + 1, h: (maxY[l] as number) - y + 1 };
  };
  let figures = several.filter(
    (l) =>
      (edges[l] as number) >= FIGURE.edges &&
      !falls(l) &&
      !partOfDiagram(l) &&
      !isPanel(image, onLight, labels, l, box(l), areas[l] as number, reach[l] as number),
  );
  if (figures.length === 0) return null;
  const letters = areas.reduce<number[]>((all, area, l) => {
    if (l > 0 && area >= FIGURE.area / 8) all.push(l);
    return all;
  }, []);
  const inRow = (a: number, b: number) => {
    const ha = (maxY[a] as number) - (minY[a] as number) + 1;
    const hb = (maxY[b] as number) - (minY[b] as number) + 1;
    const h = Math.min(ha, hb);
    const shift = Math.abs(
      (maxY[a] as number) + (minY[a] as number) - (maxY[b] as number) - (minY[b] as number),
    );
    const gap = Math.max(
      (minX[a] as number) - (maxX[b] as number),
      (minX[b] as number) - (maxX[a] as number),
    );
    return (
      Math.max(ha, hb) <= h * FIGURE.letterHeight &&
      shift <= 2 * h * FIGURE.letterShift &&
      gap > -h * FIGURE.letterShift &&
      gap <= h * FIGURE.letterGap
    );
  };
  const rows = new Map(figures.map((l) => [l, letters.filter((m) => m !== l && inRow(l, m))]));
  // The colors of the pieces in those rows, counted in one go.
  const wanted = new Uint8Array(count + 1);
  for (const row of rows.values()) for (const m of row) wanted[m] = colors.has(m) ? 0 : 1;
  for (const [l, of] of colorsOf(image, labels, wanted, page)) colors.set(l, of);
  // Dropping one letter may make its neighbor the odd one out.
  for (let before = -1; before !== figures.length;) {
    before = figures.length;
    const kept = new Set(figures);
    figures = figures.filter((l) => {
      const row = (rows.get(l) as number[]).filter((m) => !kept.has(m));
      if (row.length === 0) return true;
      const others = row.flatMap((m) => colors.get(m)?.tones ?? []);
      const alike = tones(l).reduce((sum, t) => sum + (has(others, t) ? t.share : 0), 0);
      return alike < FIGURE.letterColors;
    });
  }
  if (figures.length === 0) return null;
  const kept = new Uint8Array(count + 1);
  for (const l of figures) kept[l] = 1;
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = kept[labels[i] as number] as number;
  return mask;
}

/**
 * Is the piece `l` a panel: a box whose light ground reaches its rim? `onLight`
 * is the luminance on the light page, `area` the number of pixels of the piece.
 */
function isPanel(
  image: RgbaImage,
  onLight: Float32Array,
  labels: Int32Array,
  l: number,
  { x: x0, y: y0, w, h }: Box,
  area: number,
  reach: number,
): boolean {
  if (area < w * h * FIGURE.panelBox) return false;
  const { data, width } = image;
  const pale = new Uint8Array(w * h);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const from = (y0 + y) * width + x0 + x;
      const p = from * 4;
      if (
        labels[from] === l &&
        Math.min(data[p] as number, data[p + 1] as number, data[p + 2] as number) >=
          FIGURE.ground &&
        1.05 / (onLight[from] as number) < FIGURE.edge
      )
        pale[i] = 1;
    }
  }
  const { labels: parts, count } = labelComponents(pale, w, h, 4);
  // Where the ground lies along each side.
  const [top, bottom] = [new Uint8Array(w), new Uint8Array(w)];
  const [left, right] = [new Uint8Array(h), new Uint8Array(h)];
  const reaches = new Uint8Array(count + 1);
  const inside = new Int32Array(count + 1);
  const rim = Math.min(w, h) * FIGURE.groundRim;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const part = parts[i] as number;
      if (!part) continue;
      const below = h - 1 - y;
      const beside = w - 1 - x;
      if (y <= reach) top[x] = reaches[part] = 1;
      if (below <= reach) bottom[x] = reaches[part] = 1;
      if (x <= reach) left[y] = reaches[part] = 1;
      if (beside <= reach) right[y] = reaches[part] = 1;
      if (Math.min(x, y, beside, below) >= rim) inside[part]!++;
    }
  }
  const sides = [top, bottom, left, right].filter(
    (side) => side.reduce((sum, v) => sum + v, 0) >= side.length * FIGURE.groundSide,
  );
  const ground = inside.reduce((sum, pixels, part) => sum + (reaches[part] ? pixels : 0), 0);
  return sides.length >= 2 && ground >= area * FIGURE.groundShare;
}

/** Is `tone` one of `tones`, with a real share there and in its own piece? */
const has = (tones: readonly Tone[], tone: Tone) =>
  tone.share >= FIGURE.common &&
  tones.some(
    (t) => t.share >= FIGURE.common && distance(t.center, tone.center) <= 1.5 * FIGURE.tone,
  );

/** Is there a tone with a real share of the piece, and as much in tones far from it? */
const hasSeveral = (tones: readonly Tone[]) =>
  tones.some((main) => {
    if (main.share < FIGURE.second) return false;
    const others = tones.filter(
      (t) => t.share >= FIGURE.common && distance(t.center, main.center) >= FIGURE.apart,
    );
    return others.reduce((sum, t) => sum + t.share, 0) >= FIGURE.second;
  });

/** The axes on which the ends of a gradient are looked for: all diagonals of a cube of 3 steps. */
const AXES = [-1, 0, 1]
  .flatMap((l) => [-1, 0, 1].flatMap((a) => [-1, 0, 1].map((b) => [l, a, b] as const)))
  .slice(14)
  .map(([l, a, b]) => {
    const length = Math.hypot(l, a, b);
    return [l / length, a / length, b / length] as const;
  });

/** Do the colors of a piece lie on a gradient whose ends are clearly apart? */
function isGradient(colors: readonly { center: Lab; pixels: number }[], total: number): boolean {
  return AXES.some((axis) => {
    const along = colors
      .map(({ center: c, pixels }) => ({
        at: c[0] * axis[0] + c[1] * axis[1] + c[2] * axis[2],
        pixels,
      }))
      .sort((a, b) => a.at - b.at);
    /** Where the outermost pixels of one side end. */
    const end = (side: typeof along) => {
      let sum = 0;
      return side.find((c) => (sum += c.pixels) > total * FIGURE.gradientEnds)?.at ?? 0;
    };
    return end([...along].reverse()) - end(along) >= FIGURE.gradient;
  });
}

/**
 * The tones of the pieces marked in `wanted`: the most common color with all
 * colors close to it, then the most common of the rest, and so on.
 */
function colorsOf(
  image: RgbaImage,
  labels: Int32Array,
  wanted: Uint8Array,
  page: number,
): Map<number, Colors> {
  const { data } = image;
  const colors = new Map<number, Map<number, number>>();
  for (let i = 0, p = 0; i < labels.length; i++, p += 4) {
    const l = labels[i] as number;
    if (!wanted[l] || (data[p + 3] as number) < 128) continue;
    let of = colors.get(l);
    if (!of) colors.set(l, (of = new Map()));
    const bin =
      (((data[p] as number) >> 3) << 10) |
      (((data[p + 1] as number) >> 3) << 5) |
      ((data[p + 2] as number) >> 3);
    of.set(bin, (of.get(bin) ?? 0) + 1);
  }
  const all = new Map<number, Colors>();
  for (const [l, of] of colors) {
    let total = 0;
    for (const pixels of of.values()) total += pixels;
    const rest = [...of]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .map(([bin, pixels]) => {
        const rgb = [bin >> 10, (bin >> 5) & 31, bin & 31].map((v) => (v << 3) | 4) as [
          number,
          number,
          number,
        ];
        const lab = srgb8ToOklab(...rgb);
        const dim = (relativeLuminance8(...rgb) + 0.05) / page < FIGURE.reads;
        return { center: [lab.L, lab.a, lab.b] as const, pixels, dim, taken: false };
      });
    const found: Tone[] = [];
    for (const seed of rest.slice(0, FIGURE.centers)) {
      if (seed.taken) continue;
      let pixels = 0;
      for (const color of rest) {
        if (color.taken || distance(color.center, seed.center) > FIGURE.tone) continue;
        color.taken = true;
        pixels += color.pixels;
      }
      found.push({ center: seed.center, share: pixels / total, dim: seed.dim });
    }
    all.set(l, { tones: found, several: hasSeveral(found) || isGradient(rest, total) });
  }
  return all;
}
