/**
 * The decision rules of the classifier (SPEC 4.2).
 *
 * Deliberately a short cascade of readable rules over the measured metrics.
 * Principle 1 decides every doubt: when the signals do not clearly say
 * "light-mode graphic", the answer is skip.
 */

import type { Classification, ImageMetrics, ReasonCode } from '../types.js';

/**
 * Below this confidence a convert candidate is reported as `uncertain`.
 * Conversions score 0.5 right at their thresholds and rise with the margin,
 * so evidence that only just clears a threshold is not enough to convert.
 */
export const CONFIDENCE_THRESHOLD = 0.6;

export const THRESHOLDS = {
  /** Share of photographic tiles from which the whole image is a photo. */
  photo: 0.4,
  /** Share of photographic tiles from which a graphic counts as mixed content. */
  mixedShare: 0.015,
  /** ...provided at least this many tiles are photographic. */
  mixedTiles: 3,
  /** Border transparency from which the content "floats" on the page. */
  floating: 0.5,
  /** Floating content: dim share from which it vanishes on a dark page. */
  dimConvert: 0.5,
  /** ...or this much, when the image is a flat logo with very few colors. */
  dimConvertLogo: 0.25,
  /** Share of pixels in the 8 most common colors that makes a "flat logo". */
  logoPalette: 0.9,
  /**
   * Floating content: share of the dark pixels that must stand on their own
   * (no readable content in the same tile). Below it the dark part is likely
   * a shadow or outline of bright content, which already works on a dark page.
   */
  standalone: 0.6,
  /** Floating content: dim share up to which it reads fine on a dark page. */
  dimNeutral: 0.08,
  /** Opaque content: share of the border that must be light / dark. */
  border: 0.7,
  /** Opaque content: minimum share of light pixels for a light background. */
  lightBody: 0.4,
  /** Opaque content: minimum share of dark pixels for an already-dark image. */
  darkBody: 0.5,
} as const;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
/** 0 at `from`, 1 at `to`. */
const ramp = (v: number, from: number, to: number) => clamp01((v - from) / (to - from));
const round = (v: number) => Math.round(v * 100) / 100;

export function decide(m: ImageMetrics): Classification {
  const skip = (reason: ReasonCode, confidence: number, detail?: string): Classification => ({
    decision: 'skip',
    reason,
    confidence: round(clamp01(confidence)),
    ...(detail ? { detail } : {}),
    metrics: m,
  });
  const convert = (reason: ReasonCode, confidence: number, detail?: string): Classification => {
    const c = round(clamp01(confidence));
    if (c < CONFIDENCE_THRESHOLD)
      return skip('uncertain', c, `weak ${reason}${detail ? `: ${detail}` : ''}`);
    return {
      decision: 'convert',
      reason,
      confidence: c,
      ...(detail ? { detail } : {}),
      metrics: m,
    };
  };

  if (m.visibleShare < 0.002) return skip('uncertain', 0.5, 'nothing visible');

  // 1. Photographic content, whole or embedded.
  if (m.photoTileShare >= THRESHOLDS.photo) {
    return skip('photo', 0.6 + 0.4 * ramp(m.photoTileShare, THRESHOLDS.photo, 0.8));
  }
  if (m.photoTiles >= THRESHOLDS.mixedTiles && m.photoTileShare >= THRESHOLDS.mixedShare) {
    return skip(
      'mixed-content',
      0.6 + 0.4 * ramp(m.photoTileShare, THRESHOLDS.mixedShare, 0.15),
      `${m.photoTiles} of ${m.tiles} tiles look photographic`,
    );
  }
  // A few photographic tiles are not enough to call it mixed, but they lower
  // the confidence of any conversion.
  const clean = 1 - ramp(m.photoTileShare, 0, THRESHOLDS.mixedShare) * 0.5;
  // Graphics are flat; a body full of texture is not something to invert.
  const flat = ramp(m.flatShare, 0.4, 0.7);

  // 2. Content floating on a transparent canvas: the page shows around it.
  if (m.borderTransparentShare >= THRESHOLDS.floating) {
    // Mostly dark content vanishes on a dark page. A flat logo with only a
    // few colors qualifies with less dark in it (colored mark + black
    // wordmark); anything with more colors needs a clear dark majority.
    const fewColors = m.top8Share >= THRESHOLDS.logoPalette;
    if (
      m.lightShare <= 0.1 &&
      m.dimShare >= (fewColors ? THRESHOLDS.dimConvertLogo : THRESHOLDS.dimConvert)
    ) {
      const strength = Math.min(
        ramp(m.dimShare, THRESHOLDS.dimConvertLogo, 0.8),
        1 - ramp(m.lightShare, 0, 0.1),
        ramp(m.standaloneDimShare, THRESHOLDS.standalone, 0.9),
      );
      return convert('dark-on-transparent', (0.5 + 0.5 * strength) * clean);
    }
    if (m.visibleShare >= 0.6 && m.lightShare >= 0.6 && m.dimShare >= 0.01 && m.dimShare <= 0.35) {
      // A light panel with dark content on it (window capture with a shadow,
      // rounded card): a light background that happens to have a margin.
      const strength = Math.min(
        ramp(m.lightShare, 0.6, 0.85),
        ramp(m.visibleShare, 0.6, 0.75),
        flat,
      );
      return convert(
        'light-background',
        (0.5 + 0.4 * strength) * clean,
        'light panel on a transparent canvas',
      );
    }
    if (m.dimShare <= THRESHOLDS.dimNeutral) {
      const confidence = 0.6 + 0.4 * (1 - ramp(m.dimShare, 0, THRESHOLDS.dimNeutral));
      return m.lightShare >= 0.5
        ? skip('already-dark', confidence, 'light content on a transparent canvas')
        : skip('theme-neutral', confidence);
    }
    return skip('uncertain', 0.5, 'transparent image with both dark and light or mid-tone content');
  }

  // 3. Opaque content: what the border looks like is what meets the page.
  if (m.borderDarkShare >= THRESHOLDS.border && m.darkShare >= THRESHOLDS.darkBody) {
    return skip(
      'already-dark',
      0.6 +
        0.4 *
          Math.min(
            ramp(m.borderDarkShare, THRESHOLDS.border, 0.95),
            ramp(m.darkShare, THRESHOLDS.darkBody, 0.8),
          ),
    );
  }
  if (m.borderLightShare >= THRESHOLDS.border && m.lightShare >= THRESHOLDS.lightBody) {
    const strength = Math.min(
      ramp(m.borderLightShare, THRESHOLDS.border, 0.95),
      ramp(m.lightShare, THRESHOLDS.lightBody, 0.7),
      flat,
    );
    return convert('light-background', (0.5 + 0.5 * strength) * clean);
  }
  return skip('uncertain', 0.5, 'background is neither clearly light nor clearly dark');
}
