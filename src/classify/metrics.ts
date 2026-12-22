/**
 * Pixel measurements for the classifier (SPEC 4.2). One pass over the image,
 * tile by tile, so a photo embedded in a flat screenshot shows up locally.
 */

import { srgb8ToOklab } from '../color/oklab.js';
import type { RgbaImage } from '../raster/pixels.js';
import type { RegionPlan } from '../raster/regions.js';
import type { ImageMetrics } from '../types.js';

const TILE = 32;
/** Max channel difference up to which two neighbors count as the same color. */
const FLAT_MAX = 3;
/** Max channel difference from which two neighbors form a hard edge. */
const SHARP_MIN = 40;
/** Smallest channel from which a pixel is light ground (as in the region analysis). */
const LIGHT_MIN = 180;

export const LIGHT_L = 0.85;
export const DARK_L = 0.35;
export const DIM_L = 0.45;
export const VIVID_C = 0.1;
/**
 * A tile whose visible pixels are at most this share "readable on a dark
 * page" (lighter than DIM_L) holds dark content that stands on its own.
 */
const STANDALONE_READABLE_MAX = 0.1;

// Lightness and chroma of every 5-bit-per-channel color, computed once.
let binL: Float32Array | null = null;
let binC: Float32Array | null = null;
function binTables(): [Float32Array, Float32Array] {
  if (binL && binC) return [binL, binC];
  const l = new Float32Array(32768);
  const c = new Float32Array(32768);
  for (let i = 0; i < 32768; i++) {
    // Use the top of each bin for white-ish bins so that pure white stays L=1.
    const expand = (v: number) => (v << 3) | (v >> 2);
    const lab = srgb8ToOklab(expand(i >> 10), expand((i >> 5) & 31), expand(i & 31));
    l[i] = lab.L;
    c[i] = Math.hypot(lab.a, lab.b);
  }
  binL = l;
  binC = c;
  return [l, c];
}

/**
 * A tile looks photographic when most neighboring pixels differ a little
 * (texture, noise, gradients) and it is not just a hard-edged shape whose
 * edges were smeared by lossy compression: such a tile still has clear hard
 * edges and most of its pixels sit near one background color.
 */
export function isPhotoTile(soft: number, sharp: number, nearMode: number): boolean {
  return soft >= 0.45 && (sharp < 0.02 || nearMode < 0.5);
}

/**
 * Measure an image. With the region plan of the selective engine, the result
 * also says how the photographic tiles relate to the kept regions.
 */
export function measure(image: RgbaImage, plan?: RegionPlan): ImageMetrics {
  const { data, width, height } = image;
  const keep = plan?.keep;
  let restFlat = 0;
  let restPairs = 0;
  let photoTilesOutside = 0;
  const [L, C] = binTables();
  const hist = new Uint32Array(32768);
  let visible = 0;
  let flat = 0;
  let soft = 0;
  let sharp = 0;
  let tiles = 0;
  let photoTiles = 0;
  let dimTotal = 0;
  let dimStandalone = 0;

  const tileHist = new Uint16Array(4096);
  const touched: number[] = [];

  for (let ty = 0; ty < height; ty += TILE) {
    const y1 = Math.min(height, ty + TILE);
    for (let tx = 0; tx < width; tx += TILE) {
      const x1 = Math.min(width, tx + TILE);
      let tVisible = 0;
      let tFlat = 0;
      let tSoft = 0;
      let tSharp = 0;
      let tDim = 0;
      let tKept = 0;
      /** Content (not light ground) outside the kept regions. */
      let tLoose = 0;
      for (let y = ty; y < y1; y++) {
        let i = (y * width + tx) * 4;
        for (let x = tx; x < x1; x++, i += 4) {
          if ((data[i + 3] as number) < 128) continue;
          const r = data[i] as number;
          const g = data[i + 1] as number;
          const b = data[i + 2] as number;
          tVisible++;
          const kept = keep !== undefined && keep[i >> 2] === 1;
          // A figure on the canvas is kept, but it is no picture that was
          // found: where one has photographic tiles, another photo of the
          // image may not be a figure, and would be converted in part.
          if (kept && plan?.kind[i >> 2] !== 3) tKept++;
          else if (r < LIGHT_MIN || g < LIGHT_MIN || b < LIGHT_MIN) tLoose++;
          const bin5 = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
          hist[bin5]!++;
          if ((L[bin5] as number) <= DIM_L) tDim++;
          const bin = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
          if (tileHist[bin] === 0) touched.push(bin);
          tileHist[bin]!++;
          // Right and down neighbors (may be in the next tile).
          for (let k = 0; k < 2; k++) {
            let j: number;
            if (k === 0) {
              if (x + 1 >= width) continue;
              j = i + 4;
            } else {
              if (y + 1 >= height) continue;
              j = i + width * 4;
            }
            if ((data[j + 3] as number) < 128) continue;
            const d = Math.max(
              Math.abs(r - (data[j] as number)),
              Math.abs(g - (data[j + 1] as number)),
              Math.abs(b - (data[j + 2] as number)),
            );
            if (d <= FLAT_MAX) tFlat++;
            else if (d >= SHARP_MIN) tSharp++;
            else tSoft++;
            if (!kept) {
              restPairs++;
              if (d <= FLAT_MAX) restFlat++;
            }
          }
        }
      }
      visible += tVisible;
      flat += tFlat;
      soft += tSoft;
      sharp += tSharp;
      dimTotal += tDim;
      if (tVisible - tDim <= tVisible * STANDALONE_READABLE_MAX) dimStandalone += tDim;

      const tPairs = tFlat + tSoft + tSharp;
      const tilePixels = (y1 - ty) * (x1 - tx);
      if (tVisible >= tilePixels * 0.5 && tilePixels >= (TILE * TILE) / 4 && tPairs > 0) {
        tiles++;
        // Share of the tile within a small distance of its most common color.
        let modeBin = 0;
        let modeCount = 0;
        for (const bin of touched) {
          if ((tileHist[bin] as number) > modeCount) {
            modeCount = tileHist[bin] as number;
            modeBin = bin;
          }
        }
        if (tSoft / tPairs >= 0.45) {
          let sr = 0;
          let sg = 0;
          let sb = 0;
          let n = 0;
          for (let y = ty; y < y1; y++) {
            let i = (y * width + tx) * 4;
            for (let x = tx; x < x1; x++, i += 4) {
              if ((data[i + 3] as number) < 128) continue;
              const r = data[i] as number;
              const g = data[i + 1] as number;
              const b = data[i + 2] as number;
              if ((((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)) === modeBin) {
                sr += r;
                sg += g;
                sb += b;
                n++;
              }
            }
          }
          const mr = sr / n;
          const mg = sg / n;
          const mb = sb / n;
          let near = 0;
          for (let y = ty; y < y1; y++) {
            let i = (y * width + tx) * 4;
            for (let x = tx; x < x1; x++, i += 4) {
              if ((data[i + 3] as number) < 128) continue;
              if (
                Math.abs((data[i] as number) - mr) <= 16 &&
                Math.abs((data[i + 1] as number) - mg) <= 16 &&
                Math.abs((data[i + 2] as number) - mb) <= 16
              )
                near++;
            }
          }
          if (isPhotoTile(tSoft / tPairs, tSharp / tPairs, near / tVisible)) {
            photoTiles++;
            // The tile's content is mostly outside the kept regions: paper
            // around a kept picture does not make its tile loose.
            if (tLoose > tKept) photoTilesOutside++;
          }
        }
      }
      for (const bin of touched) tileHist[bin] = 0;
      touched.length = 0;
    }
  }

  // Global lightness / chroma / palette statistics from the color histogram.
  let light = 0;
  let dark = 0;
  let dim = 0;
  let vivid = 0;
  let sumL = 0;
  const counts: number[] = [];
  for (let bin = 0; bin < 32768; bin++) {
    const n = hist[bin] as number;
    if (n === 0) continue;
    counts.push(n);
    const l = L[bin] as number;
    sumL += l * n;
    if (l >= LIGHT_L) light += n;
    if (l <= DARK_L) dark += n;
    if (l <= DIM_L) dim += n;
    if ((C[bin] as number) >= VIVID_C) vivid += n;
  }
  counts.sort((a, b) => b - a);
  let top8 = 0;
  for (let k = 0; k < Math.min(8, counts.length); k++) top8 += counts[k] as number;
  let colors90 = 0;
  for (let acc = 0; colors90 < counts.length && acc < visible * 0.9; colors90++)
    acc += counts[colors90] as number;

  // Border ring: what the image looks like where it meets the page.
  const ring = Math.max(1, Math.round(Math.min(width, height) / 100));
  let borderTotal = 0;
  let borderVisible = 0;
  let borderLight = 0;
  let borderDark = 0;
  const borderHist = new Map<number, number>();
  const borderPixel = (x: number, y: number) => {
    borderTotal++;
    const i = (y * width + x) * 4;
    if ((data[i + 3] as number) < 128) return;
    borderVisible++;
    const bin =
      (((data[i] as number) >> 3) << 10) |
      (((data[i + 1] as number) >> 3) << 5) |
      ((data[i + 2] as number) >> 3);
    const l = L[bin] as number;
    if (l >= LIGHT_L) borderLight++;
    if (l <= DARK_L) borderDark++;
    borderHist.set(bin, (borderHist.get(bin) ?? 0) + 1);
  };
  for (let y = 0; y < height; y++) {
    const edgeRow = y < ring || y >= height - ring;
    if (edgeRow) for (let x = 0; x < width; x++) borderPixel(x, y);
    else {
      for (let x = 0; x < Math.min(ring, width); x++) borderPixel(x, y);
      for (let x = Math.max(ring, width - ring); x < width; x++) borderPixel(x, y);
    }
  }
  let borderMode = 0;
  for (const n of borderHist.values()) borderMode = Math.max(borderMode, n);

  const pairs = flat + soft + sharp;
  const share = (n: number, total: number) => (total > 0 ? n / total : 0);
  const s = plan?.stats;
  return {
    ...(s
      ? {
          regions: {
            keptShare: share(s.kept, s.visible),
            keptVividShare: share(s.keptVivid, s.visible),
            keptPictureShare: share(s.keptPicture, s.visible),
            keptFigureShare: share(s.keptFigure, s.visible),
            pictures: s.pictures,
            uncleanPictureShare: share(s.uncleanPicture, s.visible),
            paperShare: share(s.paper, s.visible),
            inkShare: share(s.ink, s.visible),
            inkThinShare: share(s.inkThin, s.visible),
            inkEntangledShare: share(s.inkEntangled, s.visible),
            inkStandaloneShare: share(s.inkStandalone, s.visible),
            shadowShare: share(s.shadow, s.visible),
            paleTextureShare: share(s.paleTexture, s.visible),
            inkPieces: s.inkPieces,
            canvasRimLightShare: share(s.canvasRimLight, s.canvasRim),
            photoTilesOutside,
            flatShare: share(restFlat, restPairs),
          },
        }
      : {}),
    width,
    height,
    visibleShare: share(visible, width * height),
    borderTransparentShare: share(borderTotal - borderVisible, borderTotal),
    borderLightShare: share(borderLight, borderVisible),
    borderDarkShare: share(borderDark, borderVisible),
    borderUniformity: share(borderMode, borderVisible),
    lightShare: share(light, visible),
    darkShare: share(dark, visible),
    dimShare: share(dim, visible),
    standaloneDimShare: share(dimStandalone, dimTotal),
    vividShare: share(vivid, visible),
    meanLightness: share(sumL, visible),
    top8Share: share(top8, visible),
    colors90,
    flatShare: share(flat, pairs),
    softShare: share(soft, pairs),
    sharpShare: share(sharp, pairs),
    tiles,
    photoTiles,
    photoTileShare: share(photoTiles, tiles),
  };
}
