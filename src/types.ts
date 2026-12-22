/** Shared result types. */

export type Decision = 'convert' | 'skip';

/** Reason codes from SPEC 4.2, plus `excluded` / `forced` for user overrides. */
export type ReasonCode =
  | 'light-background'
  | 'dark-on-transparent'
  | 'photo'
  | 'already-dark'
  | 'theme-neutral'
  | 'mixed-content'
  | 'uncertain'
  | 'unsupported'
  | 'already-themed'
  | 'adopted'
  | 'excluded'
  | 'forced';

export interface Classification {
  decision: Decision;
  reason: ReasonCode;
  /** 0..1: how sure the classifier is of this decision. */
  confidence: number;
  /** Free-form specifics, e.g. `animated`, `svg:embedded-image`, `border not light`. */
  detail?: string;
  /** The measurements the decision was based on, when the image could be read. */
  metrics?: ImageMetrics;
}

/** Measurements taken from the pixels of an image. All shares are 0..1. */
export interface ImageMetrics {
  width: number;
  height: number;
  /** Pixels with alpha >= 128, as a share of all pixels. */
  visibleShare: number;
  /** Share of the outer border ring that is transparent. */
  borderTransparentShare: number;
  /** Of the visible border pixels: share that is light (OKLab L >= 0.85). */
  borderLightShare: number;
  /** Of the visible border pixels: share that is dark (L <= 0.35). */
  borderDarkShare: number;
  /** Of the visible border pixels: share of the single most common color. */
  borderUniformity: number;
  /** Of the visible pixels: share that is light (L >= 0.85). */
  lightShare: number;
  /** Of the visible pixels: share that is dark (L <= 0.35). */
  darkShare: number;
  /** Of the visible pixels: share too dark to read on a dark page (L <= 0.45). */
  dimShare: number;
  /**
   * Of the dim pixels: share lying in tiles with (almost) nothing readable on
   * a dark page next to them. High for a black wordmark, low for a shadow or
   * outline drawn around bright content. Measured on a fixed tile grid, so a
   * shadow that crosses a tile boundary still counts as partly standalone.
   */
  standaloneDimShare: number;
  /** Of the visible pixels: share with noticeable chroma (C >= 0.1). */
  vividShare: number;
  /** Mean OKLab lightness of the visible pixels. */
  meanLightness: number;
  /** Palette concentration: share of visible pixels in the 8 most common colors. */
  top8Share: number;
  /** Number of distinct (5 bits per channel) colors needed to cover 90% of visible pixels. */
  colors90: number;
  /** Neighboring pixel pairs that are (nearly) equal. */
  flatShare: number;
  /** Neighboring pixel pairs that differ moderately: gradients, texture, noise. */
  softShare: number;
  /** Neighboring pixel pairs that differ strongly: hard edges. */
  sharpShare: number;
  /** Tiles analyzed (those with enough visible pixels). */
  tiles: number;
  /** Tiles that look photographic. */
  photoTiles: number;
  /** photoTiles / tiles. */
  photoTileShare: number;
  /**
   * What the region analysis found. Present for raster images and for SVGs
   * that the selective engine converts; an SVG that goes through the uniform
   * color function is classified without it.
   */
  regions?: RegionMetrics;
  /** SVG only: the engine that would convert it. */
  svg?: SvgEngineMetrics;
  /**
   * Share of the visible pixels that the dark variant changes. Measured only
   * for images with a figure on a transparent canvas that would otherwise be
   * converted.
   */
  changedShare?: number;
  /**
   * The contrast guard: what the dark variant would lose. Measured only for
   * images that would otherwise be converted.
   */
  contrast?: ContrastMetrics;
  /**
   * The contrast guard on a light page. Measured only for images with a
   * transparent canvas that would otherwise be converted, and not with
   * `--bright-ink`.
   */
  lightPage?: ContrastMetrics;
  /**
   * The order guard: the color scales of the image and whether the dark
   * variant shows their tones in order. Measured only for images that would
   * otherwise be converted.
   */
  order?: OrderMetrics;
  /**
   * How the image reads on the dark page as it is. Measured only for images
   * with a transparent canvas around their content.
   */
  darkPage?: DarkPageMetrics;
}

/** The image as it is, on the dark page (SPEC 4.2, "A panel on a transparent canvas"). */
export interface DarkPageMetrics {
  /** Strong edges on the light page (text, lines, marks), panel outlines aside. */
  strongEdges: number;
  /** Share of them that the dark page no longer shows. */
  lostShare: number;
  /** Dark panels: solid dark bodies that carry content readable on the dark page. */
  panels: number;
  /** Their pixels, as a share of all pixels of the image. */
  panelShare: number;
}

/** Results of the order guard (SPEC 4.3). */
export interface OrderMetrics {
  /** Color ramps found: chains of similar tones lying side by side. */
  ramps: number;
  /** Tones of the longest ramp. */
  steps: number;
  /** A ramp would come out folded: neither in order nor exactly reversed. */
  scrambled: boolean;
  /**
   * Set when the selective transform would have scrambled a ramp and the
   * variant was made by the uniform color function instead (lightness
   * inverted everywhere, nothing kept).
   */
  fallback?: 'uniform';
}

/** How an SVG would be converted (SPEC 4.3, "SVG images"). */
export interface SvgEngineMetrics {
  /**
   * `selective`: kept regions keep their colors, the rest takes the base
   * mapping. `uniform`: every color goes through the v1 color function.
   */
  engine: 'selective' | 'uniform';
  /** Why the uniform function is used instead of the selective transform. */
  fallback?: string;
  /** Color slots in the markup that reach the output. */
  slots: number;
  /** Share of the rendered pixels whose slot could be told. */
  locatedShare?: number;
  /** Slots that keep their color. */
  keptSlots?: number;
  /**
   * Selective: light content lying on the transparent canvas is kept whole.
   * False when a color it shares with content standing on the canvas made
   * that impossible, and the plain raster rules decided instead.
   */
  canvasIslands?: boolean;
  /** Slots shared by kept and changed content that were split per element... */
  sharedSlots?: number;
  /** ...and the elements whose original color was pinned to do so. */
  pinned?: number;
  /** Ink on a transparent canvas: color slots that took the tone for it... */
  canvasSlots?: number;
  /** ...slots among them that also paint ink on a panel... */
  canvasShared?: number;
  /** ...and the elements on a panel whose normal tone was pinned to split them. */
  canvasPinned?: number;
  /**
   * Why the result must not be used unasked: a color is shared by kept and
   * changed content and could not be split per element. The image is skipped.
   */
  conflict?: string;
}

/** Results of the contrast guard (SPEC 4.2). */
export interface ContrastMetrics {
  /** Strong edges of the original (text, lines) that were examined. */
  strongEdges: number;
  /** Share of them that the dark variant no longer shows. */
  lostShare: number;
}

/** Results of the region analysis (SPEC 4.3). Shares are of the visible pixels. */
export interface RegionMetrics {
  /** Pixels in kept regions: output identical to input. */
  keptShare: number;
  /** ...of which in vivid light fills and what they enclose. */
  keptVividShare: number;
  /** ...of which in picture-like regions. */
  keptPictureShare: number;
  /** ...of which in figures on a transparent canvas. */
  keptFigureShare: number;
  /** Picture-like regions found. */
  pictures: number;
  /** Pixels of pictures that do not separate cleanly from the ground. */
  uncleanPictureShare: number;
  /** Light ground outside kept regions: paper and pastel panels. */
  paperShare: number;
  /** Pixels outside kept regions too dark to read on the dark page. */
  inkShare: number;
  /** ...of which in lines and text strokes. */
  inkThinShare: number;
  /** ...of which in solid objects that also hold kept content (outlines, shadows). */
  inkEntangledShare: number;
  /** ...of which standing alone, away from every kept region. */
  inkStandaloneShare: number;
  /** Pixels treated as shadow. */
  shadowShare: number;
  /**
   * Light, softly textured ground outside kept regions: possibly a pale
   * picture that was not recognized as one.
   */
  paleTextureShare: number;
  /** Small separate pieces of ink outside kept regions: glyphs, mostly. */
  inkPieces: number;
  /**
   * Of the visible pixels right next to the transparent canvas: share that is
   * light ground. High for panels lying directly on the canvas, low for light
   * areas inside a dark outline.
   */
  canvasRimLightShare: number;
  /** Photographic tiles that lie mostly outside the kept regions. */
  photoTilesOutside: number;
  /** Neighboring pixel pairs outside kept regions that are (nearly) equal. */
  flatShare: number;
}
