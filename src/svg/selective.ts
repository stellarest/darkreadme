/**
 * The selective SVG transform (SPEC 4.3, "SVG images").
 *
 * Markup alone does not say what an element sits on, so the SVG is rendered
 * and the raster region analysis decides which areas are kept. Which pixels a
 * color slot paints is found by rendering once more with a unique marker
 * color in every slot, without anti-aliasing, and counting the pixels that
 * show a marker exactly. A slot whose pixels lie in kept regions keeps its
 * color, exactly as written; every other slot goes through the base mapping.
 *
 * When that cannot be established reliably the whole SVG goes through the
 * uniform (v1) color function instead: too much of the rendering shows no
 * marker (gradients, patterns, translucent layers), one slot paints both kept
 * and mapped areas (one style rule for many places), or colors are animated.
 */

import { createBaseMapping } from '../color/base.js';
import type { DarkTransform } from '../color/transform.js';
import { depthInside, distanceTo } from '../raster/morph.js';
import { decodeRgba } from '../raster/pixels.js';
import { analyzeRegions, type RegionPlan } from '../raster/regions.js';
import type { SvgEngineMetrics } from '../types.js';
import { rasterizeSvg, type SvgRaster } from './render.js';
import { rewriteSvg, type SvgUnsafeReason } from './transform.js';

export const SVG_SELECTIVE = {
  /** Share of the visible pixels that must show a marker exactly. */
  located: 0.85,
  /** Pixels this close to the outline of a kept region do not vote. */
  band: 2,
  /**
   * A slot paints both kept and mapped areas when its smaller part has at
   * least this many pixels...
   */
  splitPixels: 32,
  /** ...and this share of all located pixels. */
  splitShare: 0.001,
} as const;

export interface SvgConversion {
  /** The dark variant. Best effort when `unsafe` is not empty. */
  svg: string;
  themed: boolean;
  unsafe: SvgUnsafeReason[];
  /** Which engine produced `svg`, and what the slot analysis found. */
  engine: SvgEngineMetrics;
  /** The rendering the analysis was made on; absent when it was not rendered. */
  raster?: SvgRaster;
  /** The region plan of that rendering, when the selective engine was used. */
  plan?: RegionPlan;
}

/** Marker color of a slot: unique for every slot, never black. */
function marker(slot: number): [number, number, number] {
  // Multiplying by an odd constant is a bijection on 24 bits.
  const v = Math.imul(slot + 1, 0x9e3779) & 0xffffff;
  return [v >> 16, (v >> 8) & 255, v & 255];
}

/**
 * Convert an SVG: selectively when the slot analysis is reliable, with the
 * uniform color function otherwise. Throws SvgParseError for malformed
 * markup; a rendering failure is not an error (the uniform function needs no
 * rendering).
 */
export async function convertSvg(source: string, transform: DarkTransform): Promise<SvgConversion> {
  const uniform = rewriteSvg(source, (rgb) => transform.rgb8(rgb[0], rgb[1], rgb[2]));
  const used = uniform.slots.filter((slot) => slot.used).length;
  const fallback = (reason: string, extra: Partial<SvgConversion> = {}): SvgConversion => ({
    svg: uniform.svg,
    themed: uniform.themed,
    unsafe: uniform.unsafe,
    engine: { slots: used, ...extra.engine, engine: 'uniform', fallback: reason },
    ...(extra.raster ? { raster: extra.raster } : {}),
  });
  if (uniform.themed) return fallback('adapts to the color scheme itself');
  if (uniform.unsafe.length > 0) return fallback('constructs that cannot be rewritten safely');

  let raster: SvgRaster;
  try {
    raster = await rasterizeSvg(Buffer.from(source, 'utf8'));
  } catch {
    return fallback('could not be rendered');
  }
  if (uniform.animatesColor) return fallback('animated colors', { raster });
  if (used === 0) return fallback('no colors', { raster });

  // Which slot paints which pixels.
  const marked = rewriteSvg(source, (_rgb, slot) => marker(slot), {
    rootAttributes: { 'shape-rendering': 'crispEdges', 'text-rendering': 'optimizeSpeed' },
  });
  let markers;
  try {
    markers = await decodeRgba(Buffer.from(marked.svg, 'utf8'), { density: raster.density });
  } catch {
    return fallback('could not be rendered', { raster });
  }
  const { width, height } = raster.image;
  if (markers.width !== width || markers.height !== height) {
    return fallback('could not be rendered', { raster });
  }
  const n = width * height;
  const slotOf = new Map<number, number>();
  uniform.slots.forEach((slot, k) => {
    if (slot.used) {
      const [r, g, b] = marker(k);
      slotOf.set((r << 16) | (g << 8) | b, k);
    }
  });
  /** Slot painting each pixel, or -1 when the pixel shows no marker exactly. */
  const painted = new Int32Array(n).fill(-1);
  let visible = 0;
  let located = 0;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const alpha = markers.data[p + 3] as number;
    if (alpha < 128) continue;
    visible++;
    if (alpha !== 255) continue;
    const slot = slotOf.get(
      ((markers.data[p] as number) << 16) |
        ((markers.data[p + 1] as number) << 8) |
        (markers.data[p + 2] as number),
    );
    if (slot === undefined) continue;
    located++;
    painted[i] = slot;
  }
  const locatedShare = visible > 0 ? Math.round((located / visible) * 1000) / 1000 : 0;
  const found = { slots: used, locatedShare };
  if (locatedShare < SVG_SELECTIVE.located) {
    return fallback('colors could not be located in the rendering', {
      raster,
      engine: { engine: 'uniform', ...found },
    });
  }

  // Which slots keep their color. Light content lying on a transparent canvas
  // is best kept whole (`canvasIslands`); when a color is shared between such
  // content and what stands on the canvas, the plain raster rules are tried.
  const base = createBaseMapping({ bg: transform.options.bg, fg: transform.options.fg });
  const split = Math.max(SVG_SELECTIVE.splitPixels, located * SVG_SELECTIVE.splitShare);
  const vote = (plan: RegionPlan): Uint8Array | null => {
    const kept = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (plan.kind[i]) kept[i] = 1;
    const inside = depthInside(kept, width, height, SVG_SELECTIVE.band + 1);
    const outside = distanceTo(kept, width, height, SVG_SELECTIVE.band + 1);
    const inKept = new Int32Array(uniform.slots.length);
    const inMapped = new Int32Array(uniform.slots.length);
    for (let i = 0; i < n; i++) {
      const slot = painted[i] as number;
      if (slot < 0) continue;
      if ((inside[i] as number) > SVG_SELECTIVE.band) inKept[slot]!++;
      else if ((outside[i] as number) > SVG_SELECTIVE.band) inMapped[slot]!++;
    }
    const keep = new Uint8Array(uniform.slots.length);
    for (let k = 0; k < keep.length; k++) {
      const a = inKept[k] as number;
      const b = inMapped[k] as number;
      if (Math.min(a, b) >= split) return null;
      if (a > b) keep[k] = 1;
    }
    return keep;
  };
  let plan = analyzeRegions(raster.image, base, { canvasIslands: true });
  let keep = vote(plan);
  let islands = true;
  if (!keep) {
    plan = analyzeRegions(raster.image, base);
    keep = vote(plan);
    islands = false;
  }
  if (!keep) {
    return fallback('a color paints both kept and mapped areas', {
      raster,
      engine: { engine: 'uniform', ...found },
    });
  }
  const keepSlot = keep;
  let keptSlots = 0;
  uniform.slots.forEach((slot, k) => {
    if (slot.used && keepSlot[k]) keptSlots++;
  });

  const selective = rewriteSvg(source, (rgb, slot) =>
    keepSlot[slot] ? null : base.rgb8(rgb[0], rgb[1], rgb[2]),
  );
  return {
    svg: selective.svg,
    themed: false,
    unsafe: [],
    engine: { engine: 'selective', ...found, keptSlots, canvasIslands: islands },
    raster,
    plan,
  };
}
