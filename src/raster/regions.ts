/**
 * Region analysis for the selective raster transform (SPEC 4.3, "Kept
 * regions" and "Shadows").
 *
 * The base color mapping turns paper dark and ink light. Some content must not
 * go through it at all, because it already works on a dark page and whatever
 * sits on top of it relies on it staying as it is:
 *
 * - vivid light fills (chips, highlighter bars, colored boxes, logo marks)
 *   together with what they enclose;
 * - picture-like regions (photos, shaded clip art, mascots, thumbnails);
 * - figures on a transparent canvas (`figures.ts`): whole pieces in several
 *   tones that read on the dark page.
 *
 * The analysis works on the full-resolution pixels and produces a plan: which
 * pixels are frozen, and explicit output colors for the few pixels that need
 * more than the base mapping (the fringe of a kept region, shadows).
 *
 * Vocabulary used below:
 *
 * - ground: the transparent canvas plus flat light areas (paper, pastel
 *   panels). Ground is what content stands on; it always goes through the
 *   base mapping.
 * - solid object: a connected piece of non-ground that survives a
 *   morphological opening, i.e. is thicker than a line or a text stroke.
 * - seed: a vivid pixel that is light enough to read on the dark page. A
 *   weak seed is less vivid; it only counts next to real seeds, so that a
 *   gradient fill is kept or mapped as a whole.
 */

import type { BaseMapping } from '../color/base.js';
import { relativeLuminance8 } from '../color/oklab.js';
import { CANVAS } from './canvas.js';
import { findFigures } from './figures.js';
import { depthInside, distanceTo, labelComponents } from './morph.js';
import type { RgbaImage } from './pixels.js';

export const REGION = {
  /** Alpha from which a pixel counts as visible content. */
  visibleAlpha: 128,
  /** Chroma part (max - min channel, 0..255) from which a color is vivid. */
  seedChroma: 76,
  /** ...and from which it still belongs to a vivid fill it is connected to. */
  seedChromaWeak: 48,
  /** Contrast against the dark background from which a color reads on it. */
  readableContrast: 3,
  /** Smallest channel (0..255) from which a color is light: paper or pastel. */
  lightMin: 180,
  /** Largest difference to a neighbor for a pixel to count as flat. */
  flatTolerance: 8,
  /** A seed region needs a core this deep (pixels from its edge)... */
  seedDepth: 3,
  /** ...and at least this many pixels. */
  seedArea: 80,
  /**
   * A fill is bounded by a real edge where the color this far inside it and
   * the color this far outside differ by at least `fillEdge` in a channel...
   */
  fillEdgeReach: 3,
  fillEdge: 40,
  /**
   * ...and it is not kept when this many outline pixels, and this share of
   * its outline, have no such edge.
   */
  fillWeakMin: 8,
  fillWeakShare: 0.04,
  /** An enclosed hole is kept when no larger than this share of its region... */
  holeRatio: 0.6,
  /** ...and a hole of bare paper inside a picture only up to this share. */
  paperHoleRatio: 0.15,
  /**
   * A hole in a vivid fill needs this much fill around it, as a share of its
   * own area: a chip carries its text, a thin frame does not own what it frames.
   */
  holeSupport: 0.5,
  /**
   * A hole of bare paper color in a vivid fill is kept only when the fill
   * keeps a hole with content: one at least this many times smaller...
   */
  paperHoleSibling: 2,
  /**
   * ...or one of any size, when the fill around the paper-colored hole is one
   * flat color: its colors, taken this many pixels inside the fill, differ by
   * no more than `holeFlat` per channel (and the hole is within `holeRatio`).
   */
  holeColorDepth: 3,
  holeFlat: 24,
  /** Ground walled in by content joins it when below this share of the image. */
  pocketShare: 0.02,
  /** A picture filling this share of its bounding box is compact (a photo). */
  pictureCompact: 0.7,
  /**
   * ...and a rectangle when it lies along this share of every side of the box
   * and, closed, fills this share of it.
   */
  pictureBoxSide: 0.5,
  pictureBoxArea: 0.9,
  /** ...or, whatever its sides, fills this share of the box. */
  pictureBoxFull: 0.95,
  /** Largest step to a neighbor of a pixel of continuous tone. */
  toneStep: 24,
  /** Share of a picture's pixels that are continuous tone... */
  pictureTone: 0.06,
  /** ...unless this share of its pixels differs from neighbors in both directions. */
  pictureBusy: 0.9,
  /** Smallest solid object that can be a picture. */
  pictureArea: 256,
  /** A picture has a point this far from its outline: no text stroke does. */
  pictureDepth: 8,
  /**
   * ...or this far, when it is busy all over and colored: a small thumbnail
   * whose light parts leave it no deeper. Smeared text and soft gray shadows
   * are busy too, but gray.
   */
  pictureDepthBusy: 6,
  /** Largest gray share of a picture that shallow. */
  pictureShallowNeutral: 0.5,
  /** Share of a picture's pixels that differ from a neighbor. */
  pictureVariation: 0.5,
  /** Largest share of a picture within reach of its most common color... */
  pictureNearMode: 0.5,
  /** ...unless this share of its pixels differs clearly from a neighbor. */
  pictureTexture: 0.6,
  /** Canvas islands: none when this much of the image is covered (a panel). */
  islandCover: 0.6,
  /** Canvas islands: smallest area, and how far inside its deepest point lies. */
  islandArea: 64,
  islandDepth: 3,
  /** Ink this close to a kept region may be its outline or shadow. */
  standaloneDistance: 8,
  /** Share of a picture's outline with no clear step to the ground around it. */
  pictureSoftRim: 0.35,
  /** Shadow: largest chroma part of a pixel of a neutral gradient. */
  shadowChroma: 28,
  /** Shadow: largest step to a neighbor; beyond it the edge is hard. */
  shadowSoft: 16,
  /** Shadow: darkest value (largest channel) a shadow pixel may have. */
  shadowDarkest: 70,
  /** Shadow: smallest area, and smallest spread of values (or alpha), of one. */
  shadowArea: 24,
  shadowRange: 10,
  /** Shadow: largest share of its pixels at one value; more is a flat fill. */
  shadowFlat: 0.5,
  /** Shadow: smallest share of its outline that fades into bare paper. */
  shadowFade: 0.15,
  /**
   * Shadow: how far (px) its faint end is followed toward the paper, and how
   * many pixels in a row may stay at one value on the way.
   */
  shadowTail: 16,
  shadowTailFlat: 3,
  /** An object this neutral and this smooth is shading, not a picture. */
  shadingNeutral: 0.9,
  shadingTexture: 0.5,
  /** Shadow on the canvas: darkest color, largest alpha, largest alpha step. */
  shadowInk: 80,
  shadowAlpha: 250,
  shadowAlphaStep: 24,
  /** An object that is this much shadow is not a picture. */
  shadowObject: 0.5,
  /** Smallest piece of ink that counts as a glyph. */
  pieceArea: 4,
  /** Width of the band around a kept region whose pixels are unmixed. */
  fringe: 2,
  /**
   * Pale texture: light ground that varies softly in both directions (the
   * white backdrop of a photo) instead of being flat like paper. It has to
   * lie this far from every dark pixel, which rules out the anti-aliasing
   * around text and lines; lossy sources ring further out.
   */
  paleReach: 2,
  paleReachNoisy: 8,
  /** Smallest step that counts as texture in a lossy file (1 in a lossless one). */
  paleStepLossy: 4,
  /** ...and form a patch with a point this deep and at least this large. */
  paleDepth: 5,
  paleArea: 256,
  /** Largest step out of a pale patch that still counts as melting into the paper... */
  paleMelt: 3,
  /** ...and the share of its outline that has to melt for it to be a glow or a shadow. */
  paleMeltShare: 0.5,
} as const;

export interface RegionStats {
  /** Pixels with alpha >= 128. */
  visible: number;
  /** Visible pixels on flat light ground (paper, pastel panels). */
  paper: number;
  /** Pixels of kept regions (frozen interior and fringe). */
  kept: number;
  /** ...of which in vivid light fills and what they enclose. */
  keptVivid: number;
  /** ...of which in picture-like regions. */
  keptPicture: number;
  /** ...of which in figures on the transparent canvas. */
  keptFigure: number;
  /** Picture-like regions found. */
  pictures: number;
  /** Pixels of pictures that do not separate cleanly from the ground. */
  uncleanPicture: number;
  /** Mapped (not kept) visible pixels too dark to read on the dark page. */
  ink: number;
  /** ...of which in thin structures: lines and text strokes. */
  inkThin: number;
  /** ...of which in solid objects that also hold kept or light content. */
  inkEntangled: number;
  /** ...of which away from every kept region: content that stands alone. */
  inkStandalone: number;
  /** Kept visible pixels too dark to read on the dark page. */
  keptDim: number;
  /** Pixels treated as shadow. */
  shadow: number;
  /**
   * Light pixels outside kept regions that lie in softly textured patches:
   * not flat like paper, not a shadow, not the edge of text or a line. Such a
   * patch may be a pale picture that the analysis did not recognize.
   */
  paleTexture: number;
  /**
   * Small separate pieces of ink outside kept regions: glyphs, mostly. Many
   * of them mean text, which a logo mark or a mascot does not have.
   */
  inkPieces: number;
  /** Visible pixels right next to the transparent canvas... */
  canvasRim: number;
  /** ...of which light ground: a panel lying directly on the canvas. */
  canvasRimLight: number;
}

export interface RegionPlan {
  width: number;
  height: number;
  /** 1 where the output pixel must be the input pixel, untouched. */
  keep: Uint8Array;
  /** What a kept pixel belongs to: 1 a vivid fill, 2 a picture, 3 a figure; 0 elsewhere. */
  kind: Uint8Array;
  /** Pixels with an explicit output color (fringe, shadows)... */
  overrideIndex: Int32Array;
  /** ...as packed 0xRRGGBB. */
  overrideColor: Int32Array;
  overrides: number;
  stats: RegionStats;
}

export interface RegionOptions {
  /** Find and suppress shadows (default true). */
  shadows?: boolean;
  /**
   * The pixels come from a lossy file (JPEG, lossy WebP): hard edges ring
   * into the flat areas around them, which is not texture.
   */
  lossy?: boolean;
  /**
   * Keep what lies on the transparent canvas and reads on a dark page as it
   * is (the light body of a mark, with all it encloses), so that only dark
   * content standing on the canvas itself is mapped. For images whose
   * elements can be recolored one by one (SVG); a raster keeps its v2 rules.
   */
  canvasIslands?: boolean;
  /**
   * Keep the figures on a transparent canvas (`figures.ts`; default true), or
   * these: what `findFigures` said about the image.
   */
  figures?: boolean | Uint8Array;
  /**
   * Development aid: when given, the analysis stores its intermediate masks
   * here by name (one byte per pixel), for tools that draw them.
   */
  inspect?: Record<string, Uint8Array>;
}

/** Growable list of (pixel index, packed color) pairs. */
class Overrides {
  index = new Int32Array(4096);
  color = new Int32Array(4096);
  length = 0;
  push(i: number, packed: number): void {
    if (this.length === this.index.length) {
      const index = new Int32Array(this.length * 2);
      index.set(this.index);
      this.index = index;
      const color = new Int32Array(this.length * 2);
      color.set(this.color);
      this.color = color;
    }
    this.index[this.length] = i;
    this.color[this.length++] = packed;
  }
}

// Per-channel contributions to the WCAG relative luminance of an 8-bit color.
const LUM_R = new Float32Array(256);
const LUM_G = new Float32Array(256);
const LUM_B = new Float32Array(256);
for (let v = 0; v < 256; v++) {
  LUM_R[v] = relativeLuminance8(v, 0, 0);
  LUM_G[v] = relativeLuminance8(0, v, 0);
  LUM_B[v] = relativeLuminance8(0, 0, v);
}

const NEIGHBORS = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
] as const;

/** Radius of the opening that separates solid objects from lines and text. */
export function objectRadius(width: number, height: number): number {
  return Math.min(6, Math.max(3, Math.round(Math.sqrt(width * height) / 400)));
}

export function analyzeRegions(
  image: RgbaImage,
  base: BaseMapping,
  options: RegionOptions = {},
): RegionPlan {
  const { data, width, height } = image;
  const n = width * height;
  const bgLuminance = relativeLuminance8(base.bg[0], base.bg[1], base.bg[2]);
  /** Luminance from which a color reads on the dark page. */
  const readable = REGION.readableContrast * (bgLuminance + 0.05) - 0.05;

  // --- 1. Per-pixel features -------------------------------------------------
  const visible = new Uint8Array(n);
  const seed = new Uint8Array(n);
  const dim = new Uint8Array(n);
  /** Largest channel difference to a 4-neighbor (visible neighbors only). */
  const edge = new Uint8Array(n);
  const light = new Uint8Array(n);
  /** The same, counting light neighbors only: paper next to ink stays flat. */
  const lightEdge = new Uint8Array(n);
  let visibleCount = 0;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    if ((data[p + 3] as number) < REGION.visibleAlpha) continue;
    visible[i] = 1;
    visibleCount++;
    const r = data[p] as number;
    const g = data[p + 1] as number;
    const b = data[p + 2] as number;
    const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
    const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
    if (mn >= REGION.lightMin) light[i] = 1;
    const luminance = (LUM_R[r] as number) + (LUM_G[g] as number) + (LUM_B[b] as number);
    if (luminance < readable) dim[i] = 1;
    else if (mx - mn >= REGION.seedChroma) seed[i] = 2;
    else if (mx - mn >= REGION.seedChromaWeak) seed[i] = 1;
  }
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      if (!visible[i]) continue;
      const p = i * 4;
      const r = data[p] as number;
      const g = data[p + 1] as number;
      const b = data[p + 2] as number;
      if (x + 1 < width && visible[i + 1]) {
        const q = p + 4;
        let d = Math.abs(r - (data[q] as number));
        const dg = Math.abs(g - (data[q + 1] as number));
        const db = Math.abs(b - (data[q + 2] as number));
        if (dg > d) d = dg;
        if (db > d) d = db;
        if (d > (edge[i] as number)) edge[i] = d;
        if (d > (edge[i + 1] as number)) edge[i + 1] = d;
        if (light[i] && light[i + 1]) {
          if (d > (lightEdge[i] as number)) lightEdge[i] = d;
          if (d > (lightEdge[i + 1] as number)) lightEdge[i + 1] = d;
        }
      }
      if (y + 1 < height && visible[i + width]) {
        const q = p + width * 4;
        let d = Math.abs(r - (data[q] as number));
        const dg = Math.abs(g - (data[q + 1] as number));
        const db = Math.abs(b - (data[q + 2] as number));
        if (dg > d) d = dg;
        if (db > d) d = db;
        if (d > (edge[i] as number)) edge[i] = d;
        if (d > (edge[i + width] as number)) edge[i + width] = d;
        if (light[i] && light[i + width]) {
          if (d > (lightEdge[i] as number)) lightEdge[i] = d;
          if (d > (lightEdge[i + width] as number)) lightEdge[i + width] = d;
        }
      }
    }
  }

  // --- 2. Ground and the paper color ----------------------------------------
  // Ground: the canvas and everything light. Everything else is `solidMask`.
  // Light texture (a highlight in a photo, a faint decoration on the paper)
  // is ground too: a photo gets its highlights back when its shape is closed
  // below, and a decoration is no reason to freeze anything.
  const solidMask = new Uint8Array(n);
  const paperHist = new Uint32Array(32768);
  let paperCount = 0;
  let noisy = 0;
  for (let i = 0; i < n; i++) {
    if (!visible[i]) continue;
    if (!light[i]) {
      solidMask[i] = 1;
      continue;
    }
    if ((lightEdge[i] as number) > REGION.flatTolerance) continue;
    paperCount++;
    if (lightEdge[i]) noisy++;
    const p = i * 4;
    paperHist[
      (((data[p] as number) >> 3) << 10) |
        (((data[p + 1] as number) >> 3) << 5) |
        ((data[p + 2] as number) >> 3)
    ]!++;
  }
  // Lossy sources carry noise everywhere; "varies" then needs a larger step.
  const variationMin = paperCount > 0 && noisy / paperCount > 0.2 ? 4 : 1;
  // The paper: the one flat light color that covers a real share of the image.
  let paperBin = -1;
  let paperBinCount = 0;
  for (let bin = 0; bin < 32768; bin++) {
    if ((paperHist[bin] as number) > paperBinCount) {
      paperBinCount = paperHist[bin] as number;
      paperBin = bin;
    }
  }
  const hasPaper = paperBinCount >= n * 0.1;
  const paperR = hasPaper ? ((paperBin >> 10) << 3) | 4 : -1000;
  const paperG = hasPaper ? (((paperBin >> 5) & 31) << 3) | 4 : -1000;
  const paperB = hasPaper ? ((paperBin & 31) << 3) | 4 : -1000;
  const isPaper = (i: number): boolean => {
    const p = i * 4;
    return (
      visible[i] === 1 &&
      Math.abs((data[p] as number) - paperR) <= 12 &&
      Math.abs((data[p + 1] as number) - paperG) <= 12 &&
      Math.abs((data[p + 2] as number) - paperB) <= 12
    );
  };

  // The exact paper color: the most common color of the paper bin.
  let exactR = -1000;
  let exactG = -1000;
  let exactB = -1000;
  if (hasPaper) {
    const exact = new Uint32Array(512);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      if (!visible[i] || !light[i]) continue;
      const r = data[p] as number;
      const g = data[p + 1] as number;
      const b = data[p + 2] as number;
      if ((((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)) !== paperBin) continue;
      exact[((r & 7) << 6) | ((g & 7) << 3) | (b & 7)]!++;
    }
    let best = 0;
    for (let k = 1; k < 512; k++) if ((exact[k] as number) > (exact[best] as number)) best = k;
    exactR = ((paperBin >> 10) << 3) | (best >> 6);
    exactG = (((paperBin >> 5) & 31) << 3) | ((best >> 3) & 7);
    exactB = ((paperBin & 31) << 3) | (best & 7);
  }
  /** The paper color itself, give or take the dither of a renderer. */
  const barePaper = (i: number): boolean => {
    const p = i * 4;
    return (
      visible[i] === 1 &&
      Math.abs((data[p] as number) - exactR) <= 2 &&
      Math.abs((data[p + 1] as number) - exactG) <= 2 &&
      Math.abs((data[p + 2] as number) - exactB) <= 2
    );
  };

  // --- 2b. Shadows ----------------------------------------------------------
  // shadowKind: 0 none, 1 soft neutral gradient on opaque ground, 2 soft
  // translucent dark on the canvas.
  const shadowKind = new Uint8Array(n);
  /** Output color (packed) of the pixels with shadowKind 1: the mapped paper. */
  let shadowOut = new Int32Array(1);
  let shadowCount = 0;
  if (options.shadows !== false) {
    // 2b-1. A drop shadow on paper is a neutral gradient that fades softly
    // into the paper. Mapped like ink it would glow; it takes the mapped
    // paper color instead. It is recognized as a connected patch of soft
    // neutral steps that has some width, spans a range of values, is not
    // mostly one value, and fades into bare paper. Hard steps are never part of
    // it, so borders, grid lines, the edges of flat gray fills and the cores
    // of lines and text stay with the base mapping; a gradient fill inside a
    // border does not touch the paper and stays as well.
    if (hasPaper) {
      const paperOut = base.packed(exactR, exactG, exactB);

      // Soft neutral pixels. A slow gradient changes only every few pixels;
      // the flat pixels in between belong to it when a changing one is near.
      const soft = new Uint8Array(n);
      const changing = new Uint8Array(n);
      const value = new Uint8Array(n);
      let any = false;
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const e = edge[i] as number;
        if (!visible[i] || e > REGION.shadowSoft) continue;
        const r = data[p] as number;
        const g = data[p + 1] as number;
        const b = data[p + 2] as number;
        const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
        const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
        if (mx - mn > REGION.shadowChroma || mx < REGION.shadowDarkest) continue;
        soft[i] = 1;
        value[i] = mx;
        if (e >= variationMin) {
          changing[i] = 1;
          any = true;
        }
      }
      if (any) {
        const toChange = distanceTo(changing, width, height, 3);
        for (let i = 0; i < n; i++) if ((toChange[i] as number) > 2) soft[i] = 0;
        const parts = labelComponents(soft, width, height, 8);
        const partDepth = depthInside(soft, width, height, 2);
        const pCount = parts.count + 1;
        const thick = new Uint8Array(pCount);
        const lightestValue = new Uint8Array(pCount);
        const darkestValue = new Uint8Array(pCount).fill(255);
        const rim = new Int32Array(pCount);
        const fades = new Int32Array(pCount);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const i = y * width + x;
            const l = parts.labels[i] as number;
            if (!l) continue;
            if ((partDepth[i] as number) >= 2) thick[l] = 1;
            const v = value[i] as number;
            if (v > (lightestValue[l] as number)) lightestValue[l] = v;
            if (v < (darkestValue[l] as number)) darkestValue[l] = v;
            // Outline pixels, and those of them that lie against bare paper.
            let outline = false;
            let paperSide = false;
            if (x > 0 && !soft[i - 1]) {
              outline = true;
              if (barePaper(i - 1)) paperSide = true;
            }
            if (x + 1 < width && !soft[i + 1]) {
              outline = true;
              if (barePaper(i + 1)) paperSide = true;
            }
            if (y > 0 && !soft[i - width]) {
              outline = true;
              if (barePaper(i - width)) paperSide = true;
            }
            if (y + 1 < height && !soft[i + width]) {
              outline = true;
              if (barePaper(i + width)) paperSide = true;
            }
            if (outline) rim[l]!++;
            if (paperSide) fades[l]!++;
          }
        }
        // Histogram of values for the parts that qualify so far.
        const slot = new Int32Array(pCount).fill(-1);
        let slots = 0;
        for (let l = 1; l < pCount; l++) {
          if (
            thick[l] &&
            (parts.areas[l] as number) >= REGION.shadowArea &&
            (lightestValue[l] as number) - (darkestValue[l] as number) >= REGION.shadowRange
          )
            slot[l] = slots++;
        }
        if (slots > 0) {
          // The pixels near the paper color do not count: in a clean rendering
          // the long faint end of a shadow is most of its area, and would make
          // it look like a flat fill.
          const hist = new Uint32Array(slots * 256);
          const counted = new Uint32Array(slots);
          for (let i = 0; i < n; i++) {
            const l = parts.labels[i] as number;
            if (!l || (slot[l] as number) < 0 || isPaper(i)) continue;
            hist[(slot[l] as number) * 256 + (value[i] as number)]!++;
            counted[slot[l] as number]!++;
          }
          const shaded = new Uint8Array(pCount);
          for (let l = 1; l < pCount; l++) {
            const k = slot[l] as number;
            if (k < 0 || (counted[k] as number) < REGION.shadowArea) continue;
            // Largest share of the part within a narrow band of values.
            let window = 0;
            let most = 0;
            for (let v = 0; v < 256; v++) {
              window += hist[k * 256 + v] as number;
              if (v >= 7) window -= hist[k * 256 + v - 7] as number;
              if (window > most) most = window;
            }
            if (most < (counted[k] as number) * REGION.shadowFlat) shaded[l] = 1;
          }
          // The faint end of such a part. Where the paper is noisy, its last
          // values before the paper change too slowly to count as changing:
          // the part ends short of the bare paper, and what is left would be
          // mapped like slightly dark paper, a faint arc around the place of
          // the shadow. Follow the fade outward for as long as it keeps
          // getting lighter.
          const tail: number[] = [];
          for (let i = 0; i < n; i++) if (shaded[parts.labels[i] as number]) tail.push(i);
          const own = tail.length;
          /** The part whose fade a pixel continues. */
          const tailOf = new Int32Array(n);
          const reached = new Uint8Array(n);
          const level = new Uint8Array(n);
          for (let head = 0; head < tail.length; head++) {
            const i = tail[head] as number;
            const far = reached[i] as number;
            if (far >= REGION.shadowTail) continue;
            const l = head < own ? (parts.labels[i] as number) : (tailOf[i] as number);
            const v = value[i] as number;
            const x = i % width;
            for (const j of [
              x > 0 ? i - 1 : -1,
              x + 1 < width ? i + 1 : -1,
              i - width,
              i + width,
            ]) {
              if (j < 0 || j >= n || tailOf[j] || shaded[parts.labels[j] as number]) continue;
              // A soft neutral pixel near the paper color, not the paper itself.
              const w = value[j] as number;
              if (w < v || !isPaper(j) || barePaper(j)) continue;
              const still = w > v ? 0 : (level[i] as number) + 1;
              if (still > REGION.shadowTailFlat) continue;
              tailOf[j] = l;
              reached[j] = far + 1;
              level[j] = still;
              tail.push(j);
            }
          }
          // A shadow fades into bare paper, by itself or at its faint end. A
          // gradient fill inside a border does not.
          for (let head = own; head < tail.length; head++) {
            const i = tail[head] as number;
            const x = i % width;
            if (
              (x > 0 && barePaper(i - 1)) ||
              (x + 1 < width && barePaper(i + 1)) ||
              (i >= width && barePaper(i - width)) ||
              (i + width < n && barePaper(i + width))
            )
              fades[tailOf[i] as number]!++;
          }
          shadowOut = new Int32Array(1).fill(paperOut);
          for (let head = 0; head < tail.length; head++) {
            const i = tail[head] as number;
            const l = head < own ? (parts.labels[i] as number) : (tailOf[i] as number);
            if ((fades[l] as number) < (rim[l] as number) * REGION.shadowFade) continue;
            shadowKind[i] = 1;
            shadowCount++;
          }
        }
      }
    }
    // 2b-2. A translucent dark shadow on the canvas would turn into a light
    // haze. It keeps its color: dark on a dark page, it simply recedes. The
    // anti-aliased edge of dark text is translucent too, but its alpha falls
    // off within a pixel; a shadow's falls off slowly.
    const haze = new Uint8Array(n);
    let any = false;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const p = i * 4;
        const a = data[p + 3] as number;
        if (a === 0 || a >= REGION.shadowAlpha) continue;
        if (
          (data[p] as number) > REGION.shadowInk ||
          (data[p + 1] as number) > REGION.shadowInk ||
          (data[p + 2] as number) > REGION.shadowInk
        )
          continue;
        // A step up to an opaque neighbor is the object the shadow lies
        // against; any other large step in alpha is an edge.
        const hard = (q: number): boolean => {
          const other = data[q] as number;
          return other < REGION.shadowAlpha && Math.abs(a - other) > REGION.shadowAlphaStep;
        };
        if (
          (x > 0 && hard(p - 1)) ||
          (x + 1 < width && hard(p + 7)) ||
          (y > 0 && hard(p - width * 4 + 3)) ||
          (y + 1 < height && hard(p + width * 4 + 3))
        )
          continue;
        haze[i] = 1;
        any = true;
      }
    }
    if (any) {
      const parts = labelComponents(haze, width, height, 8);
      const partDepth = depthInside(haze, width, height, 2);
      const pCount = parts.count + 1;
      const thick = new Uint8Array(pCount);
      const most = new Uint8Array(pCount);
      const least = new Uint8Array(pCount).fill(255);
      for (let i = 0; i < n; i++) {
        const l = parts.labels[i] as number;
        if (!l) continue;
        if ((partDepth[i] as number) >= 2) thick[l] = 1;
        const a = data[i * 4 + 3] as number;
        if (a > (most[l] as number)) most[l] = a;
        if (a < (least[l] as number)) least[l] = a;
      }
      for (let i = 0; i < n; i++) {
        const l = parts.labels[i] as number;
        if (
          l &&
          thick[l] &&
          (parts.areas[l] as number) >= REGION.shadowArea &&
          (most[l] as number) - (least[l] as number) >= REGION.shadowRange
        ) {
          shadowKind[i] = 2;
          shadowCount++;
        }
      }
    }
  }

  // --- 3. Solid objects: opening of the non-ground --------------------------
  // Small pockets of ground walled in by content (a monitor's screen inside
  // its thin bezel) belong to the object around them: without them the thin
  // wall would not survive the opening and the object would fall apart.
  const bodyMask = solidMask.slice();
  {
    const groundMask = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (!solidMask[i]) groundMask[i] = 1;
    const pockets = labelComponents(groundMask, width, height, 4);
    const outside = new Uint8Array(pockets.count + 1);
    for (let x = 0; x < width; x++) {
      outside[pockets.labels[x] as number] = 1;
      outside[pockets.labels[(height - 1) * width + x] as number] = 1;
    }
    for (let y = 0; y < height; y++) {
      outside[pockets.labels[y * width] as number] = 1;
      outside[pockets.labels[y * width + width - 1] as number] = 1;
    }
    const limit = n * REGION.pocketShare;
    for (let i = 0; i < n; i++) {
      const l = pockets.labels[i] as number;
      if (l && !outside[l] && (pockets.areas[l] as number) <= limit) bodyMask[i] = 1;
    }
  }
  const radius = objectRadius(width, height);
  const bodyDepth = depthInside(bodyMask, width, height, radius + 1);
  // Thickness is judged without the pockets: a bold "o" with its counter
  // filled in is still only as thick as its stroke.
  // Nor does a shadow add to it: the shaded strip under a box is not a body.
  const firm = solidMask.slice();
  for (let i = 0; i < n; i++) if (shadowKind[i]) firm[i] = 0;
  const solidDepth = depthInside(firm, width, height, REGION.pictureDepth);
  const core = new Uint8Array(n);
  for (let i = 0; i < n; i++) if ((bodyDepth[i] as number) > radius) core[i] = 1;
  const toCore = distanceTo(core, width, height, radius + 1);
  const objectMask = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (bodyMask[i] && (toCore[i] as number) <= radius) objectMask[i] = 1;
  const objects = labelComponents(objectMask, width, height, 8);

  // Per-object measurements.
  const count = objects.count + 1;
  const oVariation = new Int32Array(count);
  const oTexture = new Int32Array(count);
  const oTone = new Int32Array(count);
  const oBoth = new Int32Array(count);
  const oSeed = new Int32Array(count);
  const oShadow = new Int32Array(count);
  const oNeutral = new Int32Array(count);
  const textureMin = variationMin + 5;
  const oDepth = new Uint8Array(count);
  const oLeft = new Int32Array(count).fill(width);
  const oRight = new Int32Array(count).fill(-1);
  const oTop = new Int32Array(count).fill(height);
  const oBottom = new Int32Array(count).fill(-1);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const l = objects.labels[i] as number;
      if (!l) continue;
      if ((edge[i] as number) >= variationMin) oVariation[l]!++;
      if ((edge[i] as number) >= textureMin) oTexture[l]!++;
      // Continuous tone: the pixel differs a little from its neighbors in
      // both directions, and from none of them by much. Flat shapes do not
      // vary, their anti-aliased edges vary by a lot, and a gradient along
      // one axis (a color scale) varies in one direction only. A busy
      // thumbnail varies by a lot, but everywhere and in both directions.
      if ((edge[i] as number) >= variationMin) {
        const p = i * 4;
        const step = (q: number): number =>
          Math.max(
            Math.abs((data[p] as number) - (data[q] as number)),
            Math.abs((data[p + 1] as number) - (data[q + 1] as number)),
            Math.abs((data[p + 2] as number) - (data[q + 2] as number)),
          );
        const across = Math.max(
          x > 0 && visible[i - 1] ? step(p - 4) : 0,
          x + 1 < width && visible[i + 1] ? step(p + 4) : 0,
        );
        const along = Math.max(
          y > 0 && visible[i - width] ? step(p - width * 4) : 0,
          y + 1 < height && visible[i + width] ? step(p + width * 4) : 0,
        );
        if (across >= variationMin && along >= variationMin) {
          oBoth[l]!++;
          if ((edge[i] as number) <= REGION.toneStep) oTone[l]!++;
        }
      }
      if (seed[i] === 2) oSeed[l]!++;
      if (shadowKind[i]) oShadow[l]!++;
      {
        const p = i * 4;
        const r = data[p] as number;
        const g = data[p + 1] as number;
        const b = data[p + 2] as number;
        const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
        const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
        if (mx - mn <= REGION.shadowChroma) oNeutral[l]!++;
      }
      if ((solidDepth[i] as number) > (oDepth[l] as number)) oDepth[l] = solidDepth[i] as number;
      if (x < (oLeft[l] as number)) oLeft[l] = x;
      if (x > (oRight[l] as number)) oRight[l] = x;
      if (y < (oTop[l] as number)) oTop[l] = y;
      oBottom[l] = y;
    }
  }

  // Picture candidates need their color concentration: gather their pixels.
  const candidate = new Uint8Array(count);
  let candidatePixels = 0;
  for (let l = 1; l < count; l++) {
    const area = objects.areas[l] as number;
    const busy = (oBoth[l] as number) >= area * REGION.pictureBusy;
    if (
      area >= REGION.pictureArea &&
      ((oDepth[l] as number) >= REGION.pictureDepth ||
        (busy &&
          (oDepth[l] as number) >= REGION.pictureDepthBusy &&
          (oNeutral[l] as number) <= area * REGION.pictureShallowNeutral)) &&
      (oVariation[l] as number) >= area * REGION.pictureVariation &&
      // Real texture: continuous tone, or hardly a flat pixel at all (a small
      // busy thumbnail). Flat shapes and text, however many, are a diagram,
      // and a gradient along one axis is a color scale.
      ((oTone[l] as number) >= area * REGION.pictureTone || busy) &&
      // All vivid and readable: a (gradient) fill, handled as one below.
      (oSeed[l] as number) < area * 0.9 &&
      (oShadow[l] as number) < area * REGION.shadowObject &&
      // Gray and smooth: the shaded side of a box or a strong shadow.
      !(
        (oNeutral[l] as number) >= area * REGION.shadingNeutral &&
        (oTexture[l] as number) < area * REGION.shadingTexture
      )
    ) {
      candidate[l] = 1;
      candidatePixels += area;
    }
  }
  const isPicture = new Uint8Array(count);
  if (candidatePixels > 0) {
    const start = new Int32Array(count + 1);
    for (let l = 1; l < count; l++)
      start[l + 1] = (start[l] as number) + (candidate[l] ? (objects.areas[l] as number) : 0);
    const fill = start.slice();
    const order = new Int32Array(candidatePixels);
    for (let i = 0; i < n; i++) {
      const l = objects.labels[i] as number;
      if (l && candidate[l]) order[fill[l]!++] = i;
    }
    const hist = new Uint32Array(4096);
    for (let l = 1; l < count; l++) {
      if (!candidate[l]) continue;
      const from = start[l] as number;
      const to = start[l + 1] as number;
      hist.fill(0);
      for (let k = from; k < to; k++) {
        const p = (order[k] as number) * 4;
        hist[
          (((data[p] as number) >> 4) << 8) |
            (((data[p + 1] as number) >> 4) << 4) |
            ((data[p + 2] as number) >> 4)
        ]!++;
      }
      let modeBin = 0;
      for (let bin = 1; bin < 4096; bin++)
        if ((hist[bin] as number) > (hist[modeBin] as number)) modeBin = bin;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let m = 0;
      for (let k = from; k < to; k++) {
        const p = (order[k] as number) * 4;
        const r = data[p] as number;
        const g = data[p + 1] as number;
        const b = data[p + 2] as number;
        if ((((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)) === modeBin) {
          sr += r;
          sg += g;
          sb += b;
          m++;
        }
      }
      const mr = sr / m;
      const mg = sg / m;
      const mb = sb / m;
      let near = 0;
      for (let k = from; k < to; k++) {
        const p = (order[k] as number) * 4;
        if (
          Math.abs((data[p] as number) - mr) <= 20 &&
          Math.abs((data[p + 1] as number) - mg) <= 20 &&
          Math.abs((data[p + 2] as number) - mb) <= 20
        )
          near++;
      }
      if (
        near < (to - from) * REGION.pictureNearMode ||
        (oTexture[l] as number) >= (to - from) * REGION.pictureTexture
      )
        isPicture[l] = 1;
    }
  }

  /** Walk from i toward larger `field` values; return the pixel reached. */
  const climb = (i: number, field: Uint8Array, target: number): number => {
    let at = i;
    for (let step = 0; step < 6 && (field[at] as number) < target; step++) {
      const x = at % width;
      const y = (at - x) / width;
      let best = at;
      let bestValue = field[at] as number;
      for (const [dx, dy] of NEIGHBORS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const j = ny * width + nx;
        if ((field[j] as number) > bestValue) {
          bestValue = field[j] as number;
          best = j;
        }
      }
      if (best === at) break;
      at = best;
    }
    return at;
  };

  const colorStep = (i: number, j: number): number => {
    const p = i * 4;
    const q = j * 4;
    return Math.max(
      Math.abs((data[p] as number) - (data[q] as number)),
      Math.abs((data[p + 1] as number) - (data[q + 1] as number)),
      Math.abs((data[p + 2] as number) - (data[q + 2] as number)),
    );
  };
  // --- 4. Kept regions -------------------------------------------------------
  // kind: 0 none, 1 vivid fill (and what it encloses), 2 picture, 3 figure.
  const kind = new Uint8Array(n);
  // 4a. Pictures: the whole solid object. A compact picture (a photo, a
  // thumbnail) also owns the light areas along its outline: white water at
  // the edge of a photo is part of the photo, not paper. Its shape is closed
  // to everything that lies between two of its pixels in a row or a column.
  for (let i = 0; i < n; i++) {
    const l = objects.labels[i] as number;
    if (l && isPicture[l]) kind[i] = 2;
  }
  for (let l = 1; l < count; l++) {
    if (!isPicture[l]) continue;
    const left = oLeft[l] as number;
    const top = oTop[l] as number;
    const w = (oRight[l] as number) - left + 1;
    const h = (oBottom[l] as number) - top + 1;
    if ((objects.areas[l] as number) < w * h * REGION.pictureCompact) continue;
    const rowMin = new Int32Array(h).fill(w);
    const rowMax = new Int32Array(h).fill(-1);
    const colMin = new Int32Array(w).fill(h);
    const colMax = new Int32Array(w).fill(-1);
    for (let y = 0; y < h; y++) {
      const row = (top + y) * width + left;
      for (let x = 0; x < w; x++) {
        if ((objects.labels[row + x] as number) !== l) continue;
        if (x < (rowMin[y] as number)) rowMin[y] = x;
        rowMax[y] = x;
        if (y < (colMin[x] as number)) colMin[x] = y;
        colMax[x] = y;
      }
    }
    // A picture that lies along most of every side of its bounding box is a
    // rectangle (a photo): it owns the whole box, light corners included.
    let onTop = 0;
    let onBottom = 0;
    let onLeft = 0;
    let onRight = 0;
    for (let x = 0; x < w; x++) {
      if ((colMin[x] as number) <= 1) onTop++;
      if ((colMax[x] as number) >= h - 2) onBottom++;
    }
    for (let y = 0; y < h; y++) {
      if ((rowMin[y] as number) <= 1) onLeft++;
      if ((rowMax[y] as number) >= w - 2) onRight++;
    }
    let hull = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (
          (x >= (rowMin[y] as number) && x <= (rowMax[y] as number)) ||
          (y >= (colMin[x] as number) && y <= (colMax[x] as number))
        )
          hull++;
      }
    }
    // One whose closed shape fills nearly all of the box is a rectangle even
    // when a light area (a white sky) takes most of one side.
    const box =
      hull >= w * h * REGION.pictureBoxFull ||
      (hull >= w * h * REGION.pictureBoxArea &&
        Math.min(onTop, onBottom) >= w * REGION.pictureBoxSide &&
        Math.min(onLeft, onRight) >= h * REGION.pictureBoxSide);
    // Otherwise, in a smooth picture (a drawing, clip art), a bay of bare
    // paper that is open to the outside is the page showing between its parts
    // (the gap beside the stand of a monitor): it is left out. A textured
    // picture (a photo, a painting) keeps its bays: a white sky at the edge of
    // a painting is part of it, and a photo is never converted in part.
    const smooth = (oTexture[l] as number) < (objects.areas[l] as number) * REGION.pictureTexture;
    const closed = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (
          box ||
          (x >= (rowMin[y] as number) && x <= (rowMax[y] as number)) ||
          (y >= (colMin[x] as number) && y <= (colMax[x] as number))
        )
          closed[y * w + x] = 1;
      }
    }
    if (!box && smooth) {
      const bare = (x: number, y: number): boolean => {
        const i = (top + y) * width + left + x;
        return (objects.labels[i] as number) !== l && (!visible[i] || isPaper(i));
      };
      const stack: number[] = [];
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (!closed[y * w + x] || !bare(x, y)) continue;
          if (
            x === 0 ||
            y === 0 ||
            x === w - 1 ||
            y === h - 1 ||
            !closed[y * w + x - 1] ||
            !closed[y * w + x + 1] ||
            !closed[(y - 1) * w + x] ||
            !closed[(y + 1) * w + x]
          ) {
            closed[y * w + x] = 0;
            stack.push(x, y);
          }
        }
      }
      while (stack.length > 0) {
        const y = stack.pop() as number;
        const x = stack.pop() as number;
        for (let d = 0; d < 4; d++) {
          const nx = x + (d === 0 ? -1 : d === 1 ? 1 : 0);
          const ny = y + (d === 2 ? -1 : d === 3 ? 1 : 0);
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          if (!closed[ny * w + nx] || !bare(nx, ny)) continue;
          closed[ny * w + nx] = 0;
          stack.push(nx, ny);
        }
      }
    }
    for (let y = 0; y < h; y++) {
      const row = (top + y) * width + left;
      for (let x = 0; x < w; x++) if (closed[y * w + x]) kind[row + x] = 2;
    }
  }
  // 4b. Vivid light fills: seed regions with a real core. Weaker pixels that
  // continue such a fill smoothly (the pale end of a gradient) come along, so
  // a gradient fill is not cut in two; a hard step ends the fill.
  const seedStrong = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (seed[i] === 2 && !kind[i]) seedStrong[i] = 1;
  const seedDepth = depthInside(seedStrong, width, height, REGION.seedDepth);
  const seeds = labelComponents(seedStrong, width, height, 8);
  const seedThick = new Uint8Array(seeds.count + 1);
  for (let i = 0; i < n; i++) {
    const l = seeds.labels[i] as number;
    if (l && (seedDepth[i] as number) >= REGION.seedDepth) seedThick[l] = 1;
  }
  {
    let queue = new Int32Array(1024);
    let tail = 0;
    const push = (i: number) => {
      if (tail === queue.length) {
        const grown = new Int32Array(queue.length * 2);
        grown.set(queue);
        queue = grown;
      }
      queue[tail++] = i;
    };
    for (let i = 0; i < n; i++) {
      const l = seeds.labels[i] as number;
      if (!l || !seedThick[l] || (seeds.areas[l] as number) < REGION.seedArea) continue;
      kind[i] = 1;
      push(i);
    }
    const grow = (from: number, to: number) => {
      if (seed[to] !== 1 || kind[to]) return;
      const p = from * 4;
      const q = to * 4;
      if (
        Math.abs((data[p] as number) - (data[q] as number)) > REGION.flatTolerance ||
        Math.abs((data[p + 1] as number) - (data[q + 1] as number)) > REGION.flatTolerance ||
        Math.abs((data[p + 2] as number) - (data[q + 2] as number)) > REGION.flatTolerance
      )
        return;
      kind[to] = 1;
      push(to);
    };
    for (let head = 0; head < tail; head++) {
      const i = queue[head] as number;
      const x = i % width;
      if (x > 0) grow(i, i - 1);
      if (x + 1 < width) grow(i, i + 1);
      if (i >= width) grow(i, i - width);
      if (i + width < n) grow(i, i + width);
    }
  }

  // 4b-2. A fill is kept only when real edges bound it. Where its outline has
  // no clear step to what lies beyond (the next band of a color scale, the
  // pale end of a glow), keeping it would cut a run of tones in two: one part
  // frozen, the rest mapped, and their order lost. Such a fill goes through
  // the base mapping whole, which keeps the order of its tones.
  {
    const fill = new Uint8Array(n);
    let any = false;
    for (let i = 0; i < n; i++) {
      if (kind[i] === 1) {
        fill[i] = 1;
        any = true;
      }
    }
    if (any) {
      const reach = REGION.fillEdgeReach;
      const inside = depthInside(fill, width, height, reach);
      const beyond = distanceTo(fill, width, height, reach);
      const fills = labelComponents(fill, width, height, 8);
      // What a fill encloses (the text on a chip, the faces inside a mark) is
      // its content, not its boundary: thin strokes have no color "beyond".
      const rest = new Uint8Array(n);
      for (let i = 0; i < n; i++) if (!fill[i]) rest[i] = 1;
      const around = labelComponents(rest, width, height, 4);
      const reachesEdge = new Uint8Array(around.count + 1);
      for (let x = 0; x < width; x++) {
        reachesEdge[around.labels[x] as number] = 1;
        reachesEdge[around.labels[(height - 1) * width + x] as number] = 1;
      }
      for (let y = 0; y < height; y++) {
        reachesEdge[around.labels[y * width] as number] = 1;
        reachesEdge[around.labels[y * width + width - 1] as number] = 1;
      }
      const outline = new Int32Array(fills.count + 1);
      const weak = new Int32Array(fills.count + 1);
      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 0; x < width; x++) {
          const i = row + x;
          if ((inside[i] as number) !== 1) continue;
          const l = fills.labels[i] as number;
          let at = -1;
          let outer = false;
          let soft = false;
          const look = (j: number) => {
            if (fill[j]) return;
            const a = around.labels[j] as number;
            if (!reachesEdge[a] && (around.areas[a] as number) <= (fills.areas[l] as number))
              return;
            outer = true;
            // The canvas and a picture are edges in their own right.
            if (kind[j] || !visible[j]) return;
            if (at < 0) at = climb(i, inside, reach);
            if (colorStep(at, climb(j, beyond, reach)) < REGION.fillEdge) soft = true;
          };
          if (x > 0) look(i - 1);
          if (x + 1 < width) look(i + 1);
          if (y > 0) look(i - width);
          if (y + 1 < height) look(i + width);
          if (outer) outline[l]!++;
          if (soft) weak[l]!++;
        }
      }
      const open = new Uint8Array(fills.count + 1);
      let anyOpen = false;
      for (let l = 1; l <= fills.count; l++) {
        if (
          (weak[l] as number) >=
          Math.max(REGION.fillWeakMin, (outline[l] as number) * REGION.fillWeakShare)
        ) {
          open[l] = 1;
          anyOpen = true;
        }
      }
      if (anyOpen) for (let i = 0; i < n; i++) if (open[fills.labels[i] as number]) kind[i] = 0;
    }
  }

  // 4c. Enclosed content: holes of the kept mask, size-limited. A hole that is
  // nothing but paper may be the page showing through: a picture keeps it
  // only when it is small, a fill by the rules for paper-colored holes below.
  {
    const keptRegions = labelComponents(kind, width, height, 8);
    const open = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (!kind[i]) open[i] = 1;
    const holes = labelComponents(open, width, height, 4);
    const hCount = holes.count + 1;
    const touchesEdge = new Uint8Array(hCount);
    const owner = new Int32Array(hCount);
    const seeThrough = new Int32Array(hCount);
    const hLeft = new Int32Array(hCount).fill(width);
    const hRight = new Int32Array(hCount).fill(-1);
    const hTop = new Int32Array(hCount).fill(height);
    const hBottom = new Int32Array(hCount).fill(-1);
    // Summed-area table of the kept mask, to count the fill around a hole.
    const sw = width + 1;
    const sat = new Int32Array(sw * (height + 1));
    for (let y = 0; y < height; y++) {
      let run = 0;
      for (let x = 0; x < width; x++) {
        if (kind[y * width + x]) run++;
        sat[(y + 1) * sw + x + 1] = (sat[y * sw + x + 1] as number) + run;
      }
    }
    const keptIn = (x0: number, y0: number, x1: number, y1: number): number =>
      (sat[y1 * sw + x1] as number) -
      (sat[y0 * sw + x1] as number) -
      (sat[y1 * sw + x0] as number) +
      (sat[y0 * sw + x0] as number);
    for (let y = 0; y < height; y++) {
      const row = y * width;
      const edgeRow = y === 0 || y === height - 1;
      for (let x = 0; x < width; x++) {
        const i = row + x;
        const l = holes.labels[i] as number;
        if (!l) continue;
        if (edgeRow || x === 0 || x === width - 1) touchesEdge[l] = 1;
        if (!visible[i] || (hasPaper && isPaper(i))) seeThrough[l]!++;
        if (x < (hLeft[l] as number)) hLeft[l] = x;
        if (x > (hRight[l] as number)) hRight[l] = x;
        if (y < (hTop[l] as number)) hTop[l] = y;
        hBottom[l] = y;
        if (!owner[l]) {
          if (x > 0 && kind[i - 1]) owner[l] = keptRegions.labels[i - 1] as number;
          else if (x + 1 < width && kind[i + 1]) owner[l] = keptRegions.labels[i + 1] as number;
          else if (y > 0 && kind[i - width]) owner[l] = keptRegions.labels[i - width] as number;
          else if (y + 1 < height && kind[i + width])
            owner[l] = keptRegions.labels[i + width] as number;
        }
      }
    }
    const ownerKind = new Uint8Array(keptRegions.count + 1);
    for (let i = 0; i < n; i++) {
      const l = keptRegions.labels[i] as number;
      if (l && !ownerKind[l]) ownerKind[l] = kind[i] as number;
    }
    const fillAs = new Uint8Array(hCount);
    // The largest hole with content of its own that each fill keeps.
    const sibling = new Int32Array(keptRegions.count + 1);
    const paperOnly = (l: number): boolean =>
      (seeThrough[l] as number) >= (holes.areas[l] as number) * 0.9;
    /** Whether the fill has room for the hole: its size, and enough fill around it. */
    const fits = (l: number, ratio: number): boolean => {
      const area = holes.areas[l] as number;
      if (area > (keptRegions.areas[owner[l] as number] as number) * ratio) return false;
      if (ownerKind[owner[l] as number] !== 1) return true;
      const bw = (hRight[l] as number) - (hLeft[l] as number) + 1;
      const bh = (hBottom[l] as number) - (hTop[l] as number) + 1;
      const margin = Math.max(8, Math.round(Math.min(bw, bh) / 2));
      const around = keptIn(
        Math.max(0, (hLeft[l] as number) - margin),
        Math.max(0, (hTop[l] as number) - margin),
        Math.min(width, (hRight[l] as number) + 1 + margin),
        Math.min(height, (hBottom[l] as number) + 1 + margin),
      );
      return around >= area * REGION.holeSupport;
    };
    // Holes with content of their own, and holes of pictures.
    for (let l = 1; l < hCount; l++) {
      if (touchesEdge[l] || !owner[l]) continue;
      const k = ownerKind[owner[l] as number] as number;
      const paper = paperOnly(l);
      if (paper && k === 1) continue;
      if (!fits(l, paper ? REGION.paperHoleRatio : REGION.holeRatio)) continue;
      const area = holes.areas[l] as number;
      if (k === 1 && area > (sibling[owner[l] as number] as number))
        sibling[owner[l] as number] = area;
      fillAs[l] = k;
    }
    // Paper-colored holes of fills. On the dark page such a hole is the page
    // showing through (the counter of a colored letter, the middle of a ring),
    // unless the fill is drawn with white of its own: it keeps a hole with
    // content. Then its paper-colored holes are drawn as well:
    //
    // - Large white lettering on a fill has straight strokes (i, l) that are
    //   nothing but paper color, next to letters whose anti-aliased outlines
    //   make them content. They are kept when the same fill keeps a hole of
    //   comparable size, so a label is never kept in part.
    // - The white middle of a mark that also carries white dots, the hands of
    //   a white clock on a chip: kept at any size up to `holeRatio`, when the
    //   fill around the hole is one flat color. Between fills of different
    //   colors (the segments of a donut chart) the middle belongs to none.
    {
      const candidate = new Uint8Array(hCount);
      let any = false;
      for (let l = 1; l < hCount; l++) {
        if (touchesEdge[l] || !owner[l] || ownerKind[owner[l] as number] !== 1) continue;
        if (!paperOnly(l) || !sibling[owner[l] as number]) continue;
        candidate[l] = 1;
        any = true;
      }
      if (any) {
        // The colors around each hole, taken a few pixels inside the fill.
        const keptDepth = depthInside(kind, width, height, REGION.holeColorDepth);
        const low = new Uint8Array(hCount * 3).fill(255);
        const high = new Uint8Array(hCount * 3);
        const sample = (l: number, j: number) => {
          if (!kind[j]) return;
          const p = climb(j, keptDepth, REGION.holeColorDepth) * 4;
          for (let c = 0; c < 3; c++) {
            const v = data[p + c] as number;
            if (v < (low[l * 3 + c] as number)) low[l * 3 + c] = v;
            if (v > (high[l * 3 + c] as number)) high[l * 3 + c] = v;
          }
        };
        for (let y = 0; y < height; y++) {
          const row = y * width;
          for (let x = 0; x < width; x++) {
            const i = row + x;
            const l = holes.labels[i] as number;
            if (!candidate[l]) continue;
            if (x > 0) sample(l, i - 1);
            if (x + 1 < width) sample(l, i + 1);
            if (y > 0) sample(l, i - width);
            if (y + 1 < height) sample(l, i + width);
          }
        }
        for (let l = 1; l < hCount; l++) {
          if (!candidate[l]) continue;
          let flat = true;
          for (let c = 0; c < 3; c++)
            if ((high[l * 3 + c] as number) - (low[l * 3 + c] as number) > REGION.holeFlat)
              flat = false;
          const comparable =
            (holes.areas[l] as number) <=
            (sibling[owner[l] as number] as number) * REGION.paperHoleSibling;
          if ((comparable && fits(l, REGION.paperHoleRatio)) || (flat && fits(l, REGION.holeRatio)))
            fillAs[l] = 1;
        }
      }
    }
    for (let i = 0; i < n; i++) {
      const l = holes.labels[i] as number;
      if (l && fillAs[l]) kind[i] = fillAs[l] as number;
    }
  }

  // --- 4d. Canvas islands -----------------------------------------------------
  // On a transparent canvas the page shows through, so only content that is
  // too dark to read there needs a new color: dark pixels connected to the
  // canvas (a wordmark, connectors). Everything else that touches the canvas
  // reads on the dark page already and is kept whole, with what it encloses:
  // the dark eyes of a light mascot stay dark on its light face.
  if (options.canvasIslands && visibleCount < n * REGION.islandCover) {
    const onCanvas = (i: number): boolean => {
      const x = i % width;
      return (
        (x > 0 && !visible[i - 1]) ||
        (x + 1 < width && !visible[i + 1]) ||
        (i >= width && !visible[i - width]) ||
        (i + width < n && !visible[i + width])
      );
    };
    const standalone = new Uint8Array(n);
    const queue = new Int32Array(n);
    let tail = 0;
    for (let i = 0; i < n; i++) {
      if (dim[i] && visible[i] && onCanvas(i)) {
        standalone[i] = 1;
        queue[tail++] = i;
      }
    }
    for (let head = 0; head < tail; head++) {
      const i = queue[head] as number;
      const x = i % width;
      const y = (i - x) / width;
      for (const [dx, dy] of NEIGHBORS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const j = ny * width + nx;
        if (dim[j] && visible[j] && !standalone[j]) {
          standalone[j] = 1;
          queue[tail++] = j;
        }
      }
    }
    const rest = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (visible[i] && !standalone[i]) rest[i] = 1;
    const islands = labelComponents(rest, width, height, 8);
    const restDepth = depthInside(rest, width, height, REGION.islandDepth);
    const touches = new Uint8Array(islands.count + 1);
    const deep = new Uint8Array(islands.count + 1);
    for (let i = 0; i < n; i++) {
      const l = islands.labels[i] as number;
      if (!l) continue;
      if (!touches[l] && onCanvas(i)) touches[l] = 1;
      if ((restDepth[i] as number) >= REGION.islandDepth) deep[l] = 1;
    }
    for (let i = 0; i < n; i++) {
      const l = islands.labels[i] as number;
      if (l && touches[l] && deep[l] && (islands.areas[l] as number) >= REGION.islandArea) {
        if (!kind[i]) kind[i] = 1;
      }
    }
  }

  // --- 4e. Figures on the transparent canvas ----------------------------------
  // Whole pieces, faint edges included. A photo stays a picture: it is kept
  // either way, but the classifier wants to know about it.
  const { figures: given = true } = options;
  const figures = given === true ? findFigures(image, base.bg) : given === false ? null : given;
  if (figures) for (let i = 0; i < n; i++) if (figures[i] && kind[i] !== 2) kind[i] = 3;

  // --- 5. Picture cleanliness ------------------------------------------------
  // A picture separates cleanly when it does not run off the image and its
  // outline is a clear step against the ground around it. A soft outline
  // (feathered edge, light sky melting into the paper) means the boundary is a
  // guess, and a wrong guess would transform part of the picture.
  const keptMask = new Uint8Array(n);
  const pictureMask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (kind[i]) keptMask[i] = 1;
    if (kind[i] === 2) pictureMask[i] = 1;
  }
  const depth = depthInside(keptMask, width, height, REGION.fringe + 2);
  const away = distanceTo(keptMask, width, height, REGION.standaloneDistance + 1);

  const pictureRegions = labelComponents(pictureMask, width, height, 8);
  const pCount = pictureRegions.count + 1;
  const pBorder = new Uint8Array(pCount);
  const rimTotal = new Int32Array(pCount);
  const rimSoft = new Int32Array(pCount);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const edgeRow = y === 0 || y === height - 1;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const l = pictureRegions.labels[i] as number;
      if (!l) continue;
      if (edgeRow || x === 0 || x === width - 1) pBorder[l] = 1;
      if ((depth[i] as number) !== 1) continue;
      rimTotal[l]!++;
      // An opaque ground neighbor to compare against.
      let ground = -1;
      for (const [dx, dy] of NEIGHBORS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const j = ny * width + nx;
        if (!keptMask[j] && visible[j] && !solidMask[j]) {
          ground = j;
          break;
        }
      }
      if (ground < 0) continue;
      // Soft: no visible step at all, or one that builds up slowly (a
      // feathered edge) instead of within the two pixels next to the outline.
      const near = colorStep(climb(i, depth, 2), climb(ground, away, 2));
      const far = colorStep(climb(i, depth, 4), climb(ground, away, 4));
      if (far < 16 || near < far * 0.5) rimSoft[l]!++;
    }
  }
  let pictures = 0;
  let uncleanPicture = 0;
  for (let l = 1; l < pCount; l++) {
    pictures++;
    if (pBorder[l] || (rimSoft[l] as number) > (rimTotal[l] as number) * REGION.pictureSoftRim)
      uncleanPicture += pictureRegions.areas[l] as number;
  }

  // --- 5b. Pale texture: light content that could be a missed picture --------
  // Light pixels are ground, so the pale parts of a picture (a product photo
  // on a white backdrop, cut into patches) are mapped like paper unless a
  // darker part of the same picture makes it a solid object. What gives them
  // away is texture: real paper is flat, a pale photo varies a little from
  // pixel to pixel, in both directions. The anti-aliasing of text and lines
  // varies too, but only right next to ink; a gradient that runs along one
  // axis (a title bar, a button) is constant along the other.
  let paleTexture = 0;
  {
    const changing = new Uint8Array(n);
    let any = 0;
    // The backdrop of a photo may wobble by a single level. Only a lossy
    // file has that much noise of its own; noise on the paper color itself
    // is excluded below, whatever the file.
    const paleStep = options.lossy ? REGION.paleStepLossy : 1;
    const lightStep = (p: number, j: number): number => {
      if (!light[j]) return 0;
      const q = j * 4;
      return Math.max(
        Math.abs((data[p] as number) - (data[q] as number)),
        Math.abs((data[p + 1] as number) - (data[q + 1] as number)),
        Math.abs((data[p + 2] as number) - (data[q + 2] as number)),
      );
    };
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const i = row + x;
        if (!light[i] || kind[i] || shadowKind[i] || !lightEdge[i]) continue;
        const p = i * 4;
        const across = Math.max(
          x > 0 ? lightStep(p, i - 1) : 0,
          x + 1 < width ? lightStep(p, i + 1) : 0,
        );
        if (across < paleStep || across > REGION.shadowSoft) continue;
        const along = Math.max(
          y > 0 ? lightStep(p, i - width) : 0,
          y + 1 < height ? lightStep(p, i + width) : 0,
        );
        if (along < paleStep || along > REGION.shadowSoft) continue;
        changing[i] = 1;
        any++;
      }
    }
    if (any >= REGION.paleArea / 4) {
      const reach = options.lossy || variationMin > 1 ? REGION.paleReachNoisy : REGION.paleReach;
      const toChange = distanceTo(changing, width, height, 3);
      const toSolid = distanceTo(solidMask, width, height, reach + 1);
      const pale = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        if (
          light[i] &&
          !kind[i] &&
          !shadowKind[i] &&
          (toChange[i] as number) <= 2 &&
          (toSolid[i] as number) > reach &&
          // Dither on the paper itself is paper.
          !barePaper(i)
        )
          pale[i] = 1;
      }
      const deep = depthInside(pale, width, height, REGION.paleDepth);
      const patches = labelComponents(pale, width, height, 8);
      const pCount = patches.count + 1;
      const thick = new Uint8Array(pCount);
      // A glow, the far end of a shadow or the ringing around text melts into
      // the paper: stepping out of the patch changes next to nothing. A pale
      // picture ends at an edge. Outline pixels next to ink say neither.
      const outline = new Int32Array(pCount);
      const melting = new Int32Array(pCount);
      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 0; x < width; x++) {
          const i = row + x;
          const l = patches.labels[i] as number;
          if (!l) continue;
          if ((deep[i] as number) >= REGION.paleDepth) thick[l] = 1;
          const p = i * 4;
          let out = false;
          let melts = false;
          const look = (j: number) => {
            if (pale[j]) return;
            if (visible[j] && (toSolid[j] as number) <= reach && !shadowKind[j]) return;
            out = true;
            if (shadowKind[j] || (light[j] && !kind[j] && lightStep(p, j) <= REGION.paleMelt))
              melts = true;
          };
          if (x > 0) look(i - 1);
          if (x + 1 < width) look(i + 1);
          if (y > 0) look(i - width);
          if (y + 1 < height) look(i + width);
          if (out) outline[l]!++;
          if (melts) melting[l]!++;
        }
      }
      for (let l = 1; l < pCount; l++) {
        if (
          thick[l] &&
          (patches.areas[l] as number) >= REGION.paleArea &&
          (melting[l] as number) < (outline[l] as number) * REGION.paleMeltShare
        )
          paleTexture += patches.areas[l] as number;
        else thick[l] = 0;
      }
      if (options.inspect) {
        const found = new Uint8Array(n);
        for (let i = 0; i < n; i++)
          if (pale[i]) found[i] = thick[patches.labels[i] as number] ? 1 : 2;
        options.inspect.pale = found;
        options.inspect.changing = changing;
      }
    }
  }

  // --- 6. The plan: frozen pixels and the fringe ------------------------------
  const keep = new Uint8Array(n);
  const overrides = new Overrides();
  const packed = (i: number): number => {
    const p = i * 4;
    return base.packed(data[p] as number, data[p + 1] as number, data[p + 2] as number);
  };
  const shadowTo = shadowOut[0] as number;
  for (let i = 0; i < n; i++) {
    const inside = depth[i] as number;
    if (inside > REGION.fringe || (figures && figures[i])) {
      keep[i] = 1;
      continue;
    }
    if (inside === 0 && shadowKind[i]) {
      if (shadowKind[i] === 2) keep[i] = 1;
      else if (shadowTo !== packed(i)) overrides.push(i, shadowTo);
      continue;
    }
    const outside = away[i] as number;
    if (inside === 0 && outside > REGION.fringe) continue;
    if (figures && inside === 0 && figures[climbDown(i, away, width, height)]) {
      // Around a figure is the canvas, with nothing to blend with. A pixel too
      // faint to belong to any piece is the last of its edge.
      const alpha = data[i * 4 + 3] as number;
      if (alpha > 0 && alpha < CANVAS.alpha) keep[i] = 1;
      continue;
    }
    if (!visible[i]) {
      // A faint anti-aliasing pixel on the canvas next to a kept region keeps
      // the color of the region it belongs to.
      if (inside === 0 && (data[i * 4 + 3] as number) > 0) keep[i] = 1;
      continue;
    }
    // Fringe pixel, on either side of the outline. It is a blend of the fill
    // F inside and whatever G lies outside: p = a*F + (1-a)*G. What it should
    // become is the same blend of the kept fill and the mapped outside:
    // a*F + (1-a)*base(G) = p + (1-a)*(base(G) - G).
    let boundaryIn = i;
    let boundaryOut = i;
    if (inside === 0) boundaryIn = climbDown(i, away, width, height);
    else boundaryOut = climbDown(i, depth, width, height);
    const fAt = climb(boundaryIn, depth, REGION.fringe + 1);
    const gAt = climb(boundaryOut, away, REGION.fringe + 1);
    const insideKept = inside > 0;
    const fallback = () => {
      if (insideKept) keep[i] = 1;
    };
    if ((depth[fAt] as number) <= REGION.fringe || (away[gAt] as number) <= REGION.fringe) {
      fallback();
      continue;
    }
    if (!visible[gAt]) {
      fallback();
      continue;
    }
    const p = i * 4;
    const f = fAt * 4;
    const g = gAt * 4;
    const pr = data[p] as number;
    const pg = data[p + 1] as number;
    const pb = data[p + 2] as number;
    const gr = data[g] as number;
    const gg = data[g + 1] as number;
    const gb = data[g + 2] as number;
    const fr = (data[f] as number) - gr;
    const fg = (data[f + 1] as number) - gg;
    const fb = (data[f + 2] as number) - gb;
    const span = fr * fr + fg * fg + fb * fb;
    const picture = (insideKept ? kind[i] : kind[boundaryIn]) === 2;
    if (
      span < 40 * 40 ||
      // A light pixel inside a picture is the picture's own (a highlight at
      // its edge), not a blend: blended edge pixels are never light.
      (picture && insideKept && light[i]) ||
      // The fill's own color, give or take a gradient: not a blend.
      (insideKept &&
        Math.abs(pr - gr - fr) <= REGION.flatTolerance &&
        Math.abs(pg - gg - fg) <= REGION.flatTolerance &&
        Math.abs(pb - gb - fb) <= REGION.flatTolerance)
    ) {
      fallback();
      continue;
    }
    const a = ((pr - gr) * fr + (pg - gg) * fg + (pb - gb) * fb) / span;
    const residual = Math.max(
      Math.abs(pr - gr - a * fr),
      Math.abs(pg - gg - a * fg),
      Math.abs(pb - gb - a * fb),
    );
    // A picture's own texture is not a blend: only touch a pixel of a picture
    // when it is mostly ground.
    if (residual > 24 || a >= (picture ? 0.6 : 0.97)) {
      fallback();
      continue;
    }
    if (picture && !insideKept) continue;
    const share = 1 - Math.max(0, a);
    // Ground that is a shadow goes where the shadow goes.
    const mapped = shadowKind[gAt] === 1 ? shadowTo : base.packed(gr, gg, gb);
    const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
    const out =
      (clamp(pr + share * ((mapped >> 16) - gr)) << 16) |
      (clamp(pg + share * (((mapped >> 8) & 255) - gg)) << 8) |
      clamp(pb + share * ((mapped & 255) - gb));
    if (out !== packed(i)) overrides.push(i, out);
  }

  // --- 7. Statistics for the classifier ---------------------------------------
  // Solid objects that hold both kept content and mapped dark content.
  const oKept = new Int32Array(count);
  for (let i = 0; i < n; i++) {
    const l = objects.labels[i] as number;
    if (l && kind[i]) oKept[l]!++;
  }
  const stats: RegionStats = {
    visible: visibleCount,
    paper: 0,
    kept: 0,
    keptVivid: 0,
    keptPicture: 0,
    keptFigure: 0,
    pictures,
    uncleanPicture,
    ink: 0,
    inkThin: 0,
    inkEntangled: 0,
    inkStandalone: 0,
    keptDim: 0,
    shadow: shadowCount,
    paleTexture,
    inkPieces: 0,
    canvasRim: 0,
    canvasRimLight: 0,
  };
  const inkMask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!visible[i]) continue;
    const k = kind[i] as number;
    const x = i % width;
    if (
      (x > 0 && !visible[i - 1]) ||
      (x + 1 < width && !visible[i + 1]) ||
      (i >= width && !visible[i - width]) ||
      (i + width < n && !visible[i + width])
    ) {
      stats.canvasRim++;
      if (!k && !solidMask[i]) stats.canvasRimLight++;
    }
    if (k) {
      stats.kept++;
      if (k === 1) stats.keptVivid++;
      else if (k === 2) stats.keptPicture++;
      else stats.keptFigure++;
      if (dim[i]) stats.keptDim++;
      continue;
    }
    if (!solidMask[i]) {
      stats.paper++;
      continue;
    }
    if (!dim[i] || shadowKind[i]) continue;
    stats.ink++;
    inkMask[i] = 1;
    const l = objects.labels[i] as number;
    const entangled = l !== 0 && (oKept[l] as number) >= (objects.areas[l] as number) * 0.1;
    if (!l) stats.inkThin++;
    else if (entangled) stats.inkEntangled++;
    if (!entangled && (away[i] as number) > REGION.standaloneDistance) stats.inkStandalone++;
  }
  {
    const pieces = labelComponents(inkMask, width, height, 8);
    const largest = Math.max(REGION.pieceArea, n / 2000);
    for (let l = 1; l <= pieces.count; l++) {
      const area = pieces.areas[l] as number;
      if (area >= REGION.pieceArea && area <= largest) stats.inkPieces++;
    }
  }

  if (options.inspect) options.inspect.shadow = shadowKind;
  return {
    width,
    height,
    keep,
    kind,
    overrideIndex: overrides.index,
    overrideColor: overrides.color,
    overrides: overrides.length,
    stats,
  };
}

/** Walk from i toward smaller `field` values until it reaches zero. */
function climbDown(i: number, field: Uint8Array, width: number, height: number): number {
  let at = i;
  for (let step = 0; step < 6 && (field[at] as number) > 0; step++) {
    const x = at % width;
    const y = (at - x) / width;
    let best = at;
    let bestValue = field[at] as number;
    for (const [dx, dy] of NEIGHBORS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const j = ny * width + nx;
      if ((field[j] as number) < bestValue) {
        bestValue = field[j] as number;
        best = j;
      }
    }
    if (best === at) break;
    at = best;
  }
  return at;
}
