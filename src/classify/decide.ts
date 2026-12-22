/**
 * The decision rules of the classifier (SPEC 4.2).
 *
 * Deliberately a short cascade of readable rules over the measured metrics.
 * Principle 1 decides every doubt: when the signals do not clearly say
 * "light-mode graphic", the answer is skip.
 */

import { GUARD } from '../raster/guard.js';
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
  /** Share of picture pixels from which the image is mostly a picture. */
  pictureMajority: 0.5,
  /** Picture pixels that do not separate cleanly, from which nothing is converted. */
  uncleanPicture: 0.005,
  /**
   * Light, softly textured patches bounded by edges, from which the image may
   * hold pale pictures the region analysis did not recognize.
   */
  paleTexture: 0.003,
  /** A mostly-picture image is still a figure when it has this much paper... */
  figurePaper: 0.1,
  /** ...and this much ink (captions, labels) around its pictures. */
  figureInk: 0.002,
  /**
   * Floating content: share of ink standing alone on the canvas (away from
   * every kept region) from which the image needs a dark variant.
   */
  standaloneInk: 0.005,
  /**
   * Share of the strong edges of the original (text, lines) that the dark
   * variant would not show, from which nothing is converted. A variant with a
   * transparent canvas has to stay below it on a light page as well.
   */
  contrastLost: 0.03,
  /** Share of the visible pixels that a variant has to change to be worth making. */
  changed: 0.001,
  /**
   * Floating content with light areas: small separate pieces of ink (glyphs)
   * from which it is a diagram with text, not a mark or a mascot.
   */
  textPieces: 60,
  /**
   * Floating content: share of the image area from which a dark panel (a
   * window, a card: an opaque dark body that carries readable content) is
   * more than a detail. A conversion would turn it into a light box.
   */
  darkPanel: 0.1,
  /**
   * Floating content: share of the readable content (strong edges on the
   * light page) that the dark page must take away before the image is
   * converted for its dark content. Below it the image reads as it is.
   */
  lostOnDark: 0.1,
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
    // Figures on a transparent canvas are kept as they are. When the image is
    // nothing else, the variant would be a copy of it.
    if (m.changedShare !== undefined && m.changedShare < THRESHOLDS.changed) {
      return skip('theme-neutral', 0.9, 'a figure that keeps its contrast on the dark page');
    }
    // An SVG in which one color paints both a kept mark and content that
    // would change, and that could not be split per element: part of the mark
    // would change with the rest. Leaving the image alone is better.
    if (m.svg?.conflict) return skip('uncertain', c, m.svg.conflict);
    // The order guard: the tones of a color scale (heatmap cells, a legend)
    // would come out folded, so that a middle value reads as the highest.
    // Data that reads wrong is the worst a variant can do.
    if (m.order?.scrambled) {
      return skip(
        'uncertain',
        0.9,
        'would scramble a color scale: its tones would not keep their order',
      );
    }
    // The contrast guard: the variant was made and compared with the original.
    // Text or lines that would not be visible any more are worse than no
    // dark variant at all.
    const lost = m.contrast?.lostShare ?? 0;
    if (lost >= THRESHOLDS.contrastLost) {
      return skip(
        'uncertain',
        0.6 + 0.4 * ramp(lost, THRESHOLDS.contrastLost, 4 * THRESHOLDS.contrastLost),
        `would lose contrast: ${Math.round(lost * 100)}% of the text and line edges would not be visible`,
      );
    }
    // The same test on a light page, where the variant of an image with a
    // transparent canvas may be shown as well: GitHub picks it by the theme
    // of the operating system, not by its own.
    const gone = m.lightPage?.lostShare ?? 0;
    if (gone >= THRESHOLDS.contrastLost) {
      return skip(
        'uncertain',
        0.6 + 0.4 * ramp(gone, THRESHOLDS.contrastLost, 4 * THRESHOLDS.contrastLost),
        `would not read on a light page: ${Math.round(gone * 100)}% of the text and line edges would not be visible there`,
      );
    }
    // A scale that the selective transform would fold was converted by
    // inverting lightness everywhere instead; say so.
    const how =
      m.order?.fallback === 'uniform'
        ? 'color scale: lightness inverted throughout, no colors kept'
        : undefined;
    const said = detail && how ? `${detail}; ${how}` : (detail ?? how);
    return {
      decision: 'convert',
      reason,
      confidence: c,
      ...(said ? { detail: said } : {}),
      metrics: m,
    };
  };

  if (m.visibleShare < 0.002) return skip('uncertain', 0.5, 'nothing visible');

  // 1. Photographic content, whole or embedded.
  // The selective raster engine keeps pictures as they are, so what counts is
  // the photographic content it would NOT keep (`loose`), and whether every
  // picture it found separates cleanly. Without region metrics (SVG) every
  // photographic tile is loose.
  const r = m.regions;
  const looseTiles = r ? r.photoTilesOutside : m.photoTiles;
  const looseShare = m.tiles > 0 ? looseTiles / m.tiles : 0;
  // Once the engine has found pictures, a single photographic tile it did
  // not keep means that a picture was missed or cut: some photos of the image
  // would stay and others be inverted. A partly converted photo is never
  // acceptable, so that is enough to skip.
  const missed = r !== undefined && r.pictures > 0 && r.photoTilesOutside >= 1;
  const loose =
    missed || (looseTiles >= THRESHOLDS.mixedTiles && looseShare >= THRESHOLDS.mixedShare);
  const unclean = r !== undefined && r.uncleanPictureShare >= THRESHOLDS.uncleanPicture;
  const pictureShare = Math.max(m.photoTileShare, r ? r.keptPictureShare : 0);
  // A figure: pictures on paper with captions. Everything else that is mostly
  // picture is a photo, kept regions or not.
  const figure =
    r !== undefined &&
    !loose &&
    !unclean &&
    r.paperShare >= THRESHOLDS.figurePaper &&
    r.inkShare >= THRESHOLDS.figureInk;
  if (
    !figure &&
    (m.photoTileShare >= THRESHOLDS.photo ||
      (r !== undefined && r.keptPictureShare >= THRESHOLDS.pictureMajority))
  ) {
    return skip('photo', 0.6 + 0.4 * ramp(pictureShare, THRESHOLDS.photo, 0.8));
  }
  if (loose) {
    return skip(
      'mixed-content',
      0.6 + 0.4 * ramp(looseShare, THRESHOLDS.mixedShare, 0.15),
      r
        ? `${looseTiles} of ${m.tiles} tiles look photographic outside the kept regions`
        : `${looseTiles} of ${m.tiles} tiles look photographic`,
    );
  }
  if (unclean) {
    return skip(
      'mixed-content',
      0.6 + 0.4 * ramp(r.uncleanPictureShare, THRESHOLDS.uncleanPicture, 0.05),
      'a picture region does not separate cleanly from its surroundings',
    );
  }
  // Pale pictures (product photos on a white backdrop, cut into patches) are
  // light like paper and would be mapped like paper. Their texture gives them
  // away; converting part of a picture is worse than missing a conversion.
  if (r !== undefined && r.paleTextureShare >= THRESHOLDS.paleTexture) {
    return skip(
      'mixed-content',
      0.6 + 0.4 * ramp(r.paleTextureShare, THRESHOLDS.paleTexture, 4 * THRESHOLDS.paleTexture),
      'light textured areas could be pictures that were not detected',
    );
  }
  // A few loose photographic tiles are not enough to call it mixed, but they
  // lower the confidence of any conversion.
  const clean = 1 - ramp(looseShare, 0, THRESHOLDS.mixedShare) * 0.5;
  // Graphics are flat; a body full of texture is not something to invert.
  const flat = ramp(r ? r.flatShare : m.flatShare, 0.4, 0.7);

  // 2. Content floating on a transparent canvas: the page shows around it.
  if (m.borderTransparentShare >= THRESHOLDS.floating) {
    // Transparency does not by itself mean that the content stands on the
    // page. The image as it is, on the dark page, says which it is.
    const page = m.darkPage;
    const lost = page ? page.lostShare : 0;
    // A dark panel on the canvas (a terminal window with a shadow margin, a
    // dark card with padding) brings its own background: what stands on it
    // reads on any page, and a conversion would turn the panel into a light
    // box. Judged by its panel, the image is already dark. When dark content
    // beside the panel does vanish, both readings hold: skip.
    if (page && page.panelShare >= THRESHOLDS.darkPanel) {
      if (lost < THRESHOLDS.lostOnDark) {
        return skip(
          'already-dark',
          0.6 +
            0.4 *
              Math.min(
                ramp(page.panelShare, THRESHOLDS.darkPanel, 0.5),
                1 - ramp(lost, 0, THRESHOLDS.lostOnDark),
              ),
          'dark panel on a transparent canvas',
        );
      }
      return skip(
        'uncertain',
        0.5,
        'a dark panel that reads on the dark page, next to dark content that does not',
      );
    }
    // Dark content is a reason to convert only when the dark page takes a
    // substantial share of the readable content away. With too few edges to
    // judge by, the colors alone decide, as they always did.
    const judged = page !== undefined && page.strongEdges >= GUARD.minEdges;
    const reads = judged && lost < THRESHOLDS.lostOnDark;
    const need = judged ? ramp(lost, THRESHOLDS.lostOnDark, 4 * THRESHOLDS.lostOnDark) : 1;
    // Dark content that keeps its contrast on the dark page (black on a
    // mid-gray plate, for example): nothing is wrong with the image. No later
    // rule may convert it for its dark pixels either.
    const readsAsItIs = () =>
      skip(
        'theme-neutral',
        0.6 + 0.4 * (1 - ramp(lost, 0, THRESHOLDS.lostOnDark)),
        'dark content that keeps its contrast on the dark page',
      );
    // Light content outside the kept regions would turn dark with the paper:
    // fine for a panel, wrong for the white body of a mascot.
    const restLight = r && r.keptShare < 1 ? r.paperShare / (1 - r.keptShare) : 0;
    if (r) {
      // Raster: vivid marks, colored boxes and pictures are kept as they are,
      // so they may coexist with the dark content. What matters is dark
      // content standing on the canvas itself: text, connectors, a wordmark.
      if (r.inkStandaloneShare >= THRESHOLDS.standaloneInk && restLight <= 0.1) {
        if (reads) return readsAsItIs();
        const strength = Math.min(
          ramp(r.inkStandaloneShare, THRESHOLDS.standaloneInk, 4 * THRESHOLDS.standaloneInk),
          1 - ramp(restLight, 0, 0.1),
          need,
        );
        return convert('dark-on-transparent', (0.5 + 0.5 * strength) * clean);
      }
    }
    // Mostly dark content vanishes on a dark page. A flat logo with only a
    // few colors qualifies with less dark in it (colored mark + black
    // wordmark); anything with more colors needs a clear dark majority.
    const fewColors = m.top8Share >= THRESHOLDS.logoPalette;
    if (
      !r &&
      m.lightShare <= 0.1 &&
      m.dimShare >= (fewColors ? THRESHOLDS.dimConvertLogo : THRESHOLDS.dimConvert)
    ) {
      if (reads) return readsAsItIs();
      const strength = Math.min(
        ramp(m.dimShare, THRESHOLDS.dimConvertLogo, 0.8),
        1 - ramp(m.lightShare, 0, 0.1),
        ramp(m.standaloneDimShare, THRESHOLDS.standalone, 0.9),
        need,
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
    if (r) {
      // Light areas too: panels of a diagram, or the body of a mascot. Text
      // tells them apart: a diagram is full of glyphs, a mark has next to none.
      if (
        r.inkStandaloneShare >= THRESHOLDS.standaloneInk &&
        r.inkPieces >= THRESHOLDS.textPieces
      ) {
        const strength = Math.min(
          ramp(r.inkStandaloneShare, THRESHOLDS.standaloneInk, 4 * THRESHOLDS.standaloneInk),
          ramp(r.inkPieces, THRESHOLDS.textPieces, 2.5 * THRESHOLDS.textPieces),
          flat,
        );
        return convert(
          'light-background',
          (0.5 + 0.4 * strength) * clean,
          'light panels and text on a transparent canvas',
        );
      }
    }
    // Nothing (left) that vanishes on a dark page. Light content on a
    // transparent canvas is theme-neutral too: `already-dark` is for images
    // whose own background is dark.
    const dimLeft = r ? r.inkShare : m.dimShare;
    const standsAlone = r !== undefined && r.inkStandaloneShare >= THRESHOLDS.standaloneInk;
    if (dimLeft <= THRESHOLDS.dimNeutral && !standsAlone) {
      return skip(
        'theme-neutral',
        0.6 + 0.4 * (1 - ramp(dimLeft, 0, THRESHOLDS.dimNeutral)),
        r && r.keptFigureShare >= 0.5
          ? 'a figure that keeps its contrast on the dark page'
          : m.lightShare >= 0.5
            ? 'light content on a transparent canvas'
            : undefined,
      );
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
  // With pictures kept, the body is what lies around them.
  const body =
    r && r.keptPictureShare > 0 && r.keptPictureShare < 1
      ? Math.max(m.lightShare, r.paperShare / (1 - r.keptPictureShare))
      : m.lightShare;
  if (m.borderLightShare >= THRESHOLDS.border && body >= THRESHOLDS.lightBody) {
    const strength = Math.min(
      ramp(m.borderLightShare, THRESHOLDS.border, 0.95),
      ramp(body, THRESHOLDS.lightBody, 0.7),
      flat,
    );
    return convert('light-background', (0.5 + 0.5 * strength) * clean);
  }
  return skip('uncertain', 0.5, 'background is neither clearly light nor clearly dark');
}
