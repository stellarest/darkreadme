import { describe, expect, it } from 'vitest';
import { createBaseMapping } from '../src/color/base.js';
import { relativeLuminance8 } from '../src/color/oklab.js';
import { createDarkTransform, DEFAULT_BG } from '../src/color/transform.js';
import { decide, THRESHOLDS } from '../src/classify/decide.js';
import { classifyImage } from '../src/classify/index.js';
import { GUARD } from '../src/raster/guard.js';
import { PAGE, readOnDarkPage } from '../src/raster/page.js';
import { decodeRgba, type RgbaImage } from '../src/raster/pixels.js';
import { analyzeRegions } from '../src/raster/regions.js';
import { convertPixels } from '../src/raster/transform.js';
import type { DarkPageMetrics, ImageMetrics, RegionMetrics } from '../src/types.js';
import { fixture } from './helpers.js';

type Rgb = readonly [number, number, number];

const WHITE: Rgb = [255, 255, 255];
const INK: Rgb = [20, 20, 20];
const PANEL: Rgb = [40, 44, 52];
const LIGHT_TEXT: Rgb = [171, 178, 191];
const GRAY: Rgb = [179, 179, 179];

/** A fully transparent canvas. */
function canvas(width: number, height: number): RgbaImage {
  return { data: Buffer.alloc(width * height * 4), width, height };
}

function rect(
  image: RgbaImage,
  x: number,
  y: number,
  w: number,
  h: number,
  color: Rgb,
  alpha = 255,
): void {
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const p = (yy * image.width + xx) * 4;
      image.data[p] = color[0];
      image.data[p + 1] = color[1];
      image.data[p + 2] = color[2];
      image.data[p + 3] = alpha;
    }
  }
}

/** Rows of short dashes: a stand-in for lines of text. */
function text(image: RgbaImage, x: number, y: number, rows: number, color: Rgb): void {
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < 12; k++) rect(image, x + k * 8, y + r * 10, 5, 3, color);
  }
}

const read = (image: RgbaImage, ignore?: Uint8Array) =>
  readOnDarkPage(image, WHITE, DEFAULT_BG, ignore);

describe('reading an image on the dark page', () => {
  it('loses dark text that stands on the transparent canvas', () => {
    const image = canvas(160, 100);
    text(image, 20, 20, 5, INK);
    const got = read(image);
    expect(got.strongEdges).toBeGreaterThan(GUARD.minEdges);
    expect(got.lostShare).toBe(1);
    expect(got.panels).toBe(0);
    expect(got.panelShare).toBe(0);
  });

  it('loses nothing of light text on a dark panel, and finds the panel', () => {
    const image = canvas(200, 140);
    rect(image, 20, 20, 160, 100, PANEL);
    text(image, 40, 40, 6, LIGHT_TEXT);
    const got = read(image);
    expect(got.panels).toBe(1);
    expect(got.panelShare).toBeCloseTo((160 * 100) / (200 * 140), 5);
    expect(got.strongEdges).toBeGreaterThan(GUARD.minEdges);
    expect(got.lostShare).toBe(0);
  });

  it('does not count the outline of a panel as lost content', () => {
    // The panel's own edge vanishes against the dark page, and it is much
    // longer than the edges of the one short word on the panel.
    const image = canvas(400, 300);
    rect(image, 20, 20, 360, 260, PANEL);
    for (let k = 0; k < 8; k++) rect(image, 60 + k * 8, 60, 5, 6, LIGHT_TEXT);
    const got = read(image);
    expect(got.panels).toBe(1);
    expect(got.lostEdges).toBe(0);
    expect(got.strongEdges).toBeGreaterThanOrEqual(GUARD.minEdges);
    expect(got.strongEdges).toBeLessThan(2 * (360 + 260));
  });

  it('leaves the soft edge and the shadow of a panel out as well', () => {
    const image = canvas(240, 180);
    // A shadow that fades out over ten pixels around the window...
    for (let d = 10; d >= 1; d--)
      rect(image, 40 - d, 40 - d, 160 + 2 * d, 100 + 2 * d, [0, 0, 0], 12 * (11 - d));
    // ...and an anti-aliased rim one pixel wide.
    rect(image, 39, 39, 162, 102, PANEL, 150);
    rect(image, 40, 40, 160, 100, PANEL);
    text(image, 60, 60, 6, LIGHT_TEXT);
    const got = read(image);
    expect(got.panels).toBe(1);
    expect(got.lostEdges).toBe(0);
    expect(got.lostShare).toBe(0);
  });

  it('takes a solid dark shape with nothing on it for a mark, not a panel', () => {
    const image = canvas(200, 140);
    rect(image, 20, 20, 160, 100, INK);
    const got = read(image);
    expect(got.panels).toBe(0);
    expect(got.panelShare).toBe(0);
    expect(got.lostShare).toBe(1);
  });

  it('does not take a dark body that is not solid for a panel', () => {
    // An L-shaped body: it fills well under 70% of its bounding box.
    const image = canvas(240, 240);
    rect(image, 20, 20, 60, 200, PANEL);
    rect(image, 20, 160, 200, 60, PANEL);
    text(image, 30, 40, 6, LIGHT_TEXT);
    expect((60 * 200 + 140 * 60) / (200 * 200)).toBeLessThan(PAGE.solid);
    const got = read(image);
    expect(got.panels).toBe(0);
    // Its outline is content then, and the dark page takes it away.
    expect(got.lostShare).toBeGreaterThan(0.3);
  });

  it('finds no dark panel in a light one, whose dark text reads on any page', () => {
    const image = canvas(200, 140);
    rect(image, 20, 20, 160, 100, WHITE);
    text(image, 40, 40, 6, INK);
    const got = read(image);
    expect(got.panels).toBe(0);
    expect(got.strongEdges).toBeGreaterThan(GUARD.minEdges);
    expect(got.lostShare).toBe(0);
  });

  it('counts a small dark badge beside dark text as a panel of its size', () => {
    const image = canvas(320, 100);
    text(image, 20, 20, 6, INK);
    rect(image, 240, 20, 60, 24, PANEL);
    for (let k = 0; k < 6; k++) rect(image, 246 + k * 8, 28, 5, 8, WHITE);
    const got = read(image);
    expect(got.panels).toBe(1);
    expect(got.panelShare).toBeCloseTo((60 * 24) / (320 * 100), 5);
    expect(got.panelShare).toBeLessThan(THRESHOLDS.darkPanel);
    expect(got.lostShare).toBeGreaterThan(0.5);
  });

  it('keeps dark content on a mid-gray plate: it has its contrast on any page', () => {
    const image = canvas(200, 140);
    rect(image, 20, 20, 160, 100, GRAY);
    text(image, 40, 40, 6, [0, 0, 0]);
    const got = read(image);
    expect(got.panels).toBe(0);
    expect(got.strongEdges).toBeGreaterThan(GUARD.minEdges);
    expect(got.lostShare).toBe(0);
  });

  it('does not count the edges of ignored pixels', () => {
    const image = canvas(160, 100);
    text(image, 20, 20, 5, INK);
    const all = read(image);
    const ignore = new Uint8Array(160 * 100).fill(1);
    const none = read(image, ignore);
    expect(all.strongEdges).toBeGreaterThan(0);
    expect(none.strongEdges).toBe(0);
    expect(none.lostShare).toBe(0);
  });

  it('says nothing about an image with too few edges', () => {
    const image = canvas(64, 64);
    rect(image, 30, 30, 4, 4, INK);
    const got = read(image);
    expect(got.strongEdges).toBeLessThan(GUARD.minEdges);
    expect(got.lostEdges).toBe(got.strongEdges);
    expect(got.lostShare).toBe(0);
  });
});

describe('decide, for content on a transparent canvas', () => {
  const base: ImageMetrics = {
    width: 800,
    height: 600,
    visibleShare: 0.9,
    borderTransparentShare: 1,
    borderLightShare: 0,
    borderDarkShare: 0,
    borderUniformity: 0,
    lightShare: 0.04,
    darkShare: 0.92,
    dimShare: 0.92,
    standaloneDimShare: 0.9,
    vividShare: 0.01,
    meanLightness: 0.3,
    top8Share: 0.97,
    colors90: 1,
    flatShare: 0.95,
    softShare: 0.02,
    sharpShare: 0.03,
    tiles: 450,
    photoTiles: 0,
    photoTileShare: 0,
  };
  const regions: RegionMetrics = {
    keptShare: 0,
    keptVividShare: 0,
    keptPictureShare: 0,
    keptFigureShare: 0,
    pictures: 0,
    uncleanPictureShare: 0,
    paperShare: 0.04,
    inkShare: 0.92,
    inkThinShare: 0,
    inkEntangledShare: 0,
    inkStandaloneShare: 0.92,
    shadowShare: 0.05,
    paleTextureShare: 0,
    inkPieces: 400,
    canvasRimLightShare: 0.3,
    photoTilesOutside: 0,
    flatShare: 0.95,
  };
  const page = (patch: Partial<DarkPageMetrics>): DarkPageMetrics => ({
    strongEdges: 5000,
    lostShare: 0,
    panels: 0,
    panelShare: 0,
    ...patch,
  });
  /** As a raster is judged (with the region analysis) and as a uniform SVG is. */
  const both = (darkPage: DarkPageMetrics | undefined, patch: Partial<ImageMetrics> = {}) => {
    const metrics = { ...base, ...patch, ...(darkPage ? { darkPage } : {}) };
    return [decide({ ...metrics, regions }), decide(metrics)];
  };

  it('converted such images for their dark pixels alone before it read them on the dark page', () => {
    // The metrics of a dark terminal window with a shadow margin, without the
    // reading: this is what went wrong.
    for (const got of both(undefined)) {
      expect(got).toMatchObject({ decision: 'convert', reason: 'dark-on-transparent' });
    }
  });

  it('judges an image by its dark panel: already dark', () => {
    for (const got of both(page({ panels: 1, panelShare: 0.86 }))) {
      expect(got).toMatchObject({
        decision: 'skip',
        reason: 'already-dark',
        confidence: 1,
        detail: 'dark panel on a transparent canvas',
      });
    }
    // Also when light panes inside the window would make it "light panels and
    // text on a transparent canvas".
    const pane = decide({
      ...base,
      lightShare: 0.3,
      dimShare: 0.6,
      darkShare: 0.6,
      darkPage: page({ panels: 1, panelShare: 0.7 }),
      regions: { ...regions, paperShare: 0.3, inkShare: 0.6, inkStandaloneShare: 0.6 },
    });
    expect(pane).toMatchObject({ decision: 'skip', reason: 'already-dark' });
  });

  it('is less sure of a smaller panel, and of one with something lost beside it', () => {
    const [small] = both(page({ panels: 1, panelShare: 0.2 }));
    expect(small).toMatchObject({ decision: 'skip', reason: 'already-dark' });
    expect(small!.confidence).toBeLessThan(1);
    const [some] = both(page({ panels: 1, panelShare: 0.86, lostShare: 0.05 }));
    expect(some).toMatchObject({ decision: 'skip', reason: 'already-dark' });
    expect(some!.confidence).toBeLessThan(1);
  });

  it('skips as uncertain when a dark panel reads and dark content beside it does not', () => {
    for (const got of both(page({ panels: 1, panelShare: 0.4, lostShare: 0.6 }))) {
      expect(got).toMatchObject({ decision: 'skip', reason: 'uncertain' });
      expect(got.detail).toMatch(/dark panel/);
    }
  });

  it('still converts dark content next to a panel that is a detail', () => {
    for (const got of both(page({ panels: 1, panelShare: 0.04, lostShare: 0.9 }))) {
      expect(got).toMatchObject({
        decision: 'convert',
        reason: 'dark-on-transparent',
      });
    }
  });

  it('converts for dark content only when the dark page takes a substantial share away', () => {
    for (const got of both(page({ lostShare: 1 }))) {
      expect(got).toMatchObject({ decision: 'convert', reason: 'dark-on-transparent' });
    }
    // Nothing is lost: the dark content has its own ground.
    for (const got of both(page({ lostShare: 0.02 }))) {
      expect(got).toMatchObject({ decision: 'skip', reason: 'theme-neutral' });
      expect(got.detail).toMatch(/keeps its contrast/);
    }
    // Right above the threshold the two readings are close.
    for (const got of both(page({ lostShare: THRESHOLDS.lostOnDark + 0.01 }))) {
      expect(got).toMatchObject({ decision: 'skip', reason: 'uncertain' });
    }
  });

  it('is never more confident with less lost', () => {
    let previous = 0;
    for (let lost = THRESHOLDS.lostOnDark; lost <= 1.0001; lost += 0.05) {
      const [got] = both(page({ lostShare: lost }));
      expect(got!.confidence).toBeGreaterThanOrEqual(previous);
      previous = got!.confidence;
    }
    // Not 1: the little light ground of these metrics holds it back.
    expect(previous).toBeGreaterThanOrEqual(0.8);
  });

  it('goes by the colors alone when there are too few edges to read', () => {
    for (const got of both(page({ strongEdges: GUARD.minEdges - 1, lostShare: 0 }))) {
      expect(got).toMatchObject({ decision: 'convert', reason: 'dark-on-transparent' });
    }
  });

  it('leaves a light panel on a transparent canvas to the light-background rule', () => {
    const got = decide({
      ...base,
      lightShare: 0.9,
      dimShare: 0.04,
      darkShare: 0.03,
      darkPage: page({ lostShare: 0 }),
      regions: { ...regions, paperShare: 0.9, inkShare: 0.04, inkStandaloneShare: 0.04 },
    });
    expect(got).toMatchObject({
      decision: 'convert',
      reason: 'light-background',
      detail: 'light panel on a transparent canvas',
    });
  });
});

/** Share of the image that is light when it lies on the dark page. */
function lightShareOnDarkPage(image: RgbaImage): number {
  const { data, width, height } = image;
  let light = 0;
  for (let p = 0; p < data.length; p += 4) {
    const a = (data[p + 3] as number) / 255;
    const over = (v: number, bg: number) => Math.round(v * a + bg * (1 - a));
    const y = relativeLuminance8(
      over(data[p] as number, DEFAULT_BG[0]),
      over(data[p + 1] as number, DEFAULT_BG[1]),
      over(data[p + 2] as number, DEFAULT_BG[2]),
    );
    if (y >= 0.4) light++;
  }
  return light / (width * height);
}

/** What the image would become if it were converted regardless of the verdict. */
async function forced(name: string, brightInk = false): Promise<RgbaImage> {
  const image = await decodeRgba(await fixture(name));
  const mapping = createBaseMapping();
  const plan = analyzeRegions(image, mapping);
  return convertPixels(image, createDarkTransform(), mapping, plan, { brightInk }).image;
}

/** What a reader of the dark page gets: the variant, or the image as it is. */
async function shown(name: string): Promise<{ before: RgbaImage; after: RgbaImage }> {
  const input = await fixture(name);
  const before = await decodeRgba(input);
  const got = await classifyImage(input, { variant: true });
  return { before, after: got.variant ? await decodeRgba(got.variant.data) : before };
}

describe('panels on a transparent canvas (fixtures)', () => {
  const DARK_PANELS = [
    'window-dark-shadow.png',
    'window-dark-pane.png',
    'card-dark-padding.png',
    'svg-dark-panel.svg',
  ];

  it.each(DARK_PANELS)('%s: a dark panel that loses nothing on the dark page', async (name) => {
    const got = await classifyImage(await fixture(name));
    expect(got).toMatchObject({
      decision: 'skip',
      reason: 'already-dark',
      detail: 'dark panel on a transparent canvas',
    });
    expect(got.metrics?.borderTransparentShare).toBeGreaterThanOrEqual(THRESHOLDS.floating);
    expect(got.metrics?.darkPage?.panels).toBe(1);
    expect(got.metrics?.darkPage?.panelShare).toBeGreaterThan(0.5);
    expect(got.metrics?.darkPage?.lostShare).toBeLessThan(0.01);
  });

  it('a dark window whose corners alone are transparent is dark by its border', async () => {
    const got = await classifyImage(await fixture('window-dark-rounded.png'));
    expect(got).toMatchObject({ decision: 'skip', reason: 'already-dark' });
    // Not floating: the reading on the dark page is not even taken.
    expect(got.metrics?.borderTransparentShare).toBeLessThan(THRESHOLDS.floating);
    expect(got.metrics?.darkPage).toBeUndefined();
  });

  it('converts dark content on the canvas next to a small dark badge', async () => {
    const got = await classifyImage(await fixture('logo-dark-badge.png'));
    expect(got).toMatchObject({ decision: 'convert', reason: 'dark-on-transparent' });
    expect(got.metrics?.darkPage?.panels).toBe(1);
    expect(got.metrics?.darkPage?.panelShare).toBeLessThan(THRESHOLDS.darkPanel);
    expect(got.metrics?.darkPage?.lostShare).toBeGreaterThan(0.8);
  });

  it('skips when half of the image is a dark panel and the rest is dark text', async () => {
    const got = await classifyImage(await fixture('panel-dark-half.png'));
    expect(got).toMatchObject({ decision: 'skip', reason: 'uncertain' });
    expect(got.detail).toMatch(/dark panel/);
    expect(got.metrics?.darkPage?.panelShare).toBeGreaterThan(0.3);
    expect(got.metrics?.darkPage?.lostShare).toBeGreaterThan(0.3);
  });

  it('skips black content on a mid-gray plate: it reads as it is', async () => {
    const got = await classifyImage(await fixture('logo-gray-plate.png'));
    expect(got).toMatchObject({ decision: 'skip', reason: 'theme-neutral' });
    expect(got.detail).toMatch(/keeps its contrast/);
    expect(got.metrics?.darkPage?.lostShare).toBe(0);
  });

  it('leaves the controls as they were: content that stands on the canvas converts', async () => {
    for (const name of [
      'logo-black-transparent.png',
      'diagram-black-transparent.png',
      'diagram-boxes-transparent.png',
      'svg-default-fill.svg',
    ]) {
      const got = await classifyImage(await fixture(name));
      expect(got, name).toMatchObject({ decision: 'convert', reason: 'dark-on-transparent' });
      expect(got.confidence, name).toBe(1);
      expect(got.metrics?.darkPage?.panels, name).toBe(0);
      expect(got.metrics?.darkPage?.lostShare, name).toBeGreaterThan(0.9);
    }
    // ...and so does a light window with a shadow margin, by its light panel.
    const light = await classifyImage(await fixture('screenshot-shadow.png'));
    expect(light).toMatchObject({ decision: 'convert', reason: 'light-background' });
    expect(light.metrics?.darkPage?.panels).toBe(0);
  });

  it('never shows a light box where the image was dark on the dark page', async () => {
    // The measure: how much more of the image is light on the dark page than
    // before. Converting a dark window anyway turns most of it light. (With the
    // full foreground color: the tone for ink on the canvas is not that light.)
    for (const name of ['window-dark-shadow.png', 'card-dark-padding.png']) {
      const before = await decodeRgba(await fixture(name));
      const flipped = await forced(name, true);
      expect(
        lightShareOnDarkPage(flipped) - lightShareOnDarkPage(before),
        `${name}, forced`,
      ).toBeGreaterThan(0.4);
    }
    // ...and what is shown for it does not: the image itself.
    for (const name of [...DARK_PANELS, 'window-dark-rounded.png', 'panel-dark-half.png']) {
      if (name.endsWith('.svg')) continue;
      const { before, after } = await shown(name);
      expect(lightShareOnDarkPage(after), name).toBe(lightShareOnDarkPage(before));
    }
    // What does convert turns its text and lines light, never a face.
    for (const name of [
      'logo-black-transparent.png',
      'logo-dark-badge.png',
      'diagram-black-transparent.png',
      'diagram-boxes-transparent.png',
    ]) {
      const { before, after } = await shown(name);
      expect(after, name).not.toBe(before);
      expect(lightShareOnDarkPage(after) - lightShareOnDarkPage(before), name).toBeLessThan(0.25);
    }
    // A light window becomes dark, which is the point of converting it.
    const { before, after } = await shown('screenshot-shadow.png');
    expect(lightShareOnDarkPage(after)).toBeLessThan(lightShareOnDarkPage(before) - 0.4);
  });
});
