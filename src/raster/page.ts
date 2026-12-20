/**
 * How an image with a transparent canvas reads on the dark page as it is
 * (SPEC 4.2, "A panel on a transparent canvas").
 *
 * Transparency alone does not say that the content stands on the page. Two
 * measurements tell the readings apart:
 *
 * - What the dark page takes away. The original is composited on the light
 *   page and on the dark page. A strong edge of the light-page picture (text,
 *   a line, the outline of a mark) is lost when the dark-page picture shows
 *   no edge at that place. The share of lost edges is the need for a dark
 *   variant: near 1 for a black wordmark, near 0 for a dark terminal window,
 *   whose light text stands on its own dark background wherever it is shown.
 *
 * - Dark panels. A panel is an opaque body that brings its own background: a
 *   connected piece of visible pixels that is solid (it fills most of its
 *   bounding box, as a window, a card or a badge does), mostly too dark to
 *   read on the dark page, and that carries content which does read there.
 *   The dark variant would turn such a panel light, so its area is what a
 *   conversion would make worse. The outline of a panel is the edge of a
 *   background, not content: it is left out of the edge count.
 *
 * A glyph, a line and a silhouette are dark bodies too, but nothing readable
 * stands on them: they are content, and the dark page takes them away.
 */

import { relativeLuminance8 } from '../color/oklab.js';
import type { Rgb8 } from '../color/transform.js';
import { GUARD, luminance, spread } from './guard.js';
import { depthInside, labelComponents } from './morph.js';
import type { RgbaImage } from './pixels.js';

export const PAGE = {
  /** Alpha from which a pixel belongs to a body. */
  visibleAlpha: 128,
  /** Alpha from which a pixel is the opaque face of a panel, not its soft edge. */
  opaqueAlpha: 250,
  /** A body is solid when it fills this share of its bounding box. */
  solid: 0.7,
  /** ...and dark when this share of it is too dark to read on the dark page. */
  dark: 0.5,
  /**
   * Width of the band along the outline of a panel whose edges are the
   * outline itself (and its anti-aliasing), in pixels.
   */
  rim: 3,
} as const;

export interface DarkPageReading {
  /**
   * Strong edges of the image on the light page that were examined: text,
   * lines and marks. The outlines of dark panels are not among them.
   */
  strongEdges: number;
  /** ...of which the image on the dark page shows nothing. */
  lostEdges: number;
  /** lostEdges / strongEdges; 0 when there are too few edges to judge. */
  lostShare: number;
  /** Dark panels found. */
  panels: number;
  /** Their pixels, as a share of all pixels of the image. */
  panelShare: number;
}

/**
 * Measure how `image` reads on `darkPage`, compared with `lightPage`. Edges of
 * pixels marked in `ignore` are not counted: what a conversion would keep as
 * it is has no say in whether the rest needs one.
 */
export function readOnDarkPage(
  image: RgbaImage,
  lightPage: Rgb8,
  darkPage: Rgb8,
  ignore?: Uint8Array,
): DarkPageReading {
  const { data, width, height } = image;
  const n = width * height;
  const y0 = luminance(image, lightPage);
  const y1 = luminance(image, darkPage);

  // Pixels that take part in an edge the dark page shows, spread by the reach.
  const edge = new Uint8Array(n);
  const visibleEdge = (i: number, j: number) => {
    const a = y1[i] as number;
    const b = y1[j] as number;
    return (a > b ? a / b : b / a) >= GUARD.strong;
  };
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (x + 1 < width && visibleEdge(i, i + 1)) edge[i] = edge[i + 1] = 1;
      if (y + 1 < height && visibleEdge(i, i + width)) edge[i] = edge[i + width] = 1;
    }
  }
  const near = spread(edge, width, height, GUARD.reach);
  const strong = (i: number, j: number) => {
    const a = y0[i] as number;
    const b = y0[j] as number;
    return (a > b ? a / b : b / a) >= GUARD.strong;
  };

  // Bodies: connected pieces of visible pixels, with their bounding boxes and
  // how much of each is too dark to read on the dark page.
  const visible = new Uint8Array(n);
  for (let i = 0; i < n; i++) if ((data[i * 4 + 3] as number) >= PAGE.visibleAlpha) visible[i] = 1;
  const bodies = labelComponents(visible, width, height, 8);
  const { labels, count, areas } = bodies;
  const minX = new Int32Array(count + 1).fill(width);
  const maxX = new Int32Array(count + 1).fill(-1);
  const minY = new Int32Array(count + 1).fill(height);
  const maxY = new Int32Array(count + 1).fill(-1);
  const dim = new Int32Array(count + 1);
  /** Luminance (plus 0.05) from which a color reads on the dark page. */
  const readable =
    GUARD.strong * (relativeLuminance8(darkPage[0], darkPage[1], darkPage[2]) + 0.05);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const l = labels[i] as number;
      if (!l) continue;
      if (x < (minX[l] as number)) minX[l] = x;
      if (x > (maxX[l] as number)) maxX[l] = x;
      if (y < (minY[l] as number)) minY[l] = y;
      if (y > (maxY[l] as number)) maxY[l] = y;
      if ((y1[i] as number) < readable) dim[l]!++;
    }
  }
  // 1 a solid dark body, 2 one that also carries readable content: a panel.
  const kind = new Uint8Array(count + 1);
  let candidates = 0;
  for (let l = 1; l <= count; l++) {
    const area = areas[l] as number;
    const box =
      ((maxX[l] as number) - (minX[l] as number) + 1) *
      ((maxY[l] as number) - (minY[l] as number) + 1);
    if (area >= PAGE.solid * box && (dim[l] as number) >= PAGE.dark * area) {
      kind[l] = 1;
      candidates++;
    }
  }
  let panels = 0;
  let panelPixels = 0;
  /** Pixels on the outline of a panel. */
  let rim: Uint8Array | null = null;
  if (candidates > 0) {
    // Content of a body: strong edges inside it that the dark page shows.
    const content = new Int32Array(count + 1);
    const inside = (i: number, j: number) => {
      const l = labels[i] as number;
      if (!kind[l] || labels[j] !== l || !strong(i, j)) return;
      if (ignore && (ignore[i] || ignore[j])) return;
      if (near[i] || near[j]) content[l]!++;
    };
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i++) {
        if (!labels[i]) continue;
        if (x + 1 < width) inside(i, i + 1);
        if (y + 1 < height) inside(i, i + width);
      }
    }
    for (let l = 1; l <= count; l++) {
      if (kind[l] && (content[l] as number) >= GUARD.minEdges) {
        kind[l] = 2;
        panels++;
        panelPixels += areas[l] as number;
      }
    }
    if (panels > 0) {
      const face = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        if (kind[labels[i] as number] === 2 && (data[i * 4 + 3] as number) >= PAGE.opaqueAlpha)
          face[i] = 1;
      }
      const depth = depthInside(face, width, height, PAGE.rim + 1);
      rim = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        if (kind[labels[i] as number] === 2 && (depth[i] as number) <= PAGE.rim) rim[i] = 1;
      }
    }
  }

  let strongEdges = 0;
  let lostEdges = 0;
  const examine = (i: number, j: number) => {
    if (!strong(i, j)) return;
    if (ignore && (ignore[i] || ignore[j])) return;
    if (rim && (rim[i] || rim[j])) return;
    strongEdges++;
    if (!near[i] && !near[j]) lostEdges++;
  };
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (x + 1 < width) examine(i, i + 1);
      if (y + 1 < height) examine(i, i + width);
    }
  }
  return {
    strongEdges,
    lostEdges,
    lostShare: strongEdges >= GUARD.minEdges ? lostEdges / strongEdges : 0,
    panels,
    panelShare: n > 0 ? panelPixels / n : 0,
  };
}
