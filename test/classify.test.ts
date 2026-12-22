import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { CONFIDENCE_THRESHOLD, decide } from '../src/classify/decide.js';
import { classifyImage } from '../src/classify/index.js';
import { isPhotoTile, measure } from '../src/classify/metrics.js';
import type { ImageMetrics, RegionMetrics } from '../src/types.js';
import { fixture, FIXTURES } from './helpers.js';

const expected = JSON.parse(readFileSync(join(FIXTURES, 'expected.json'), 'utf8')) as Record<
  string,
  { decision: string; reason: string }
>;

describe('fixture verdicts', () => {
  it('has an expectation for every fixture image and no stale entries', () => {
    // `scales.json` is not an image: it holds the sample points of the heatmap fixtures.
    const images = readdirSync(FIXTURES)
      .filter((f) => f !== 'expected.json' && f !== 'scales.json' && !f.startsWith('.'))
      .sort();
    expect(Object.keys(expected).sort()).toEqual(images);
  });

  it.each(Object.entries(expected))('%s', async (name, want) => {
    const got = await classifyImage(await fixture(name));
    expect({ decision: got.decision, reason: got.reason }).toEqual(want);
    expect(got.confidence).toBeGreaterThanOrEqual(0);
    expect(got.confidence).toBeLessThanOrEqual(1);
    if (got.decision === 'convert')
      expect(got.confidence).toBeGreaterThanOrEqual(CONFIDENCE_THRESHOLD);
    // Every decision that looked at pixels carries the metrics behind it.
    if (got.reason !== 'unsupported' && got.reason !== 'already-themed')
      expect(got.metrics).toBeDefined();
  });

  it('skips a figure whose pale photo patches would be mapped like paper, and says so', async () => {
    const got = await classifyImage(await fixture('figure-pale-patches.png'));
    expect(got.detail).toMatch(/light textured areas/);
    expect(got.metrics?.regions?.paleTextureShare).toBeGreaterThan(0.01);
    // Ordinary diagrams have none of it.
    for (const name of ['flowchart-white.png', 'screenshot-shadow.png', 'ui-light.png']) {
      const plain = await classifyImage(await fixture(name));
      expect(plain.metrics?.regions?.paleTextureShare).toBe(0);
    }
  });

  it('checks the variant of everything it converts with the contrast guard', async () => {
    for (const name of ['flowchart-white.png', 'diagram-highlight.png', 'svg-attributes.svg']) {
      const got = await classifyImage(await fixture(name));
      expect(got.decision, name).toBe('convert');
      expect(got.metrics?.contrast?.strongEdges, name).toBeGreaterThan(100);
      expect(got.metrics?.contrast?.lostShare, name).toBeLessThan(0.01);
    }
    // What is skipped anyway is not measured.
    const skipped = await classifyImage(await fixture('figure-pale-patches.png'));
    expect(skipped.metrics?.contrast).toBeUndefined();
  });

  it('says why unsupported inputs are unsupported', async () => {
    const detail = async (name: string) => (await classifyImage(await fixture(name))).detail;
    expect(await detail('animated.gif')).toBe('animated');
    expect(await detail('animated.webp')).toBe('animated');
    expect(await detail('animated.png')).toBe('animated');
    expect(await detail('icon-12.png')).toBe('tiny');
    expect(await detail('svg-embedded-raster.svg')).toBe('svg: embedded-image');
    expect(await detail('svg-color-filter.svg')).toBe('svg: color-filter');
    expect(await detail('svg-foreign-object.svg')).toBe('svg: foreign-object');
  });
});

describe('classifyImage on bad input', () => {
  it('never throws: unreadable bytes are unsupported', async () => {
    for (const bytes of [
      Buffer.alloc(0),
      Buffer.from('not an image'),
      Buffer.from('<svg><rect fill="red></svg>'),
    ]) {
      const got = await classifyImage(bytes);
      expect(got.decision).toBe('skip');
      expect(got.reason).toBe('unsupported');
      expect(got.detail).toMatch(/^unreadable/);
    }
  });

  it('skips static GIFs (format out of scope) and tiny SVGs', async () => {
    const gif = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#fff' } })
      .gif()
      .toBuffer();
    expect(await classifyImage(gif)).toMatchObject({
      decision: 'skip',
      reason: 'unsupported',
      detail: 'format: gif',
    });
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><path d="M0,0h12v12z"/></svg>',
    );
    expect(await classifyImage(svg)).toMatchObject({
      decision: 'skip',
      reason: 'unsupported',
      detail: 'tiny',
    });
  });

  it('treats an SVG that follows the color scheme by itself as already themed', async () => {
    const svg = (style: string) =>
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><style>${style}</style><rect class="a" width="64" height="64"/></svg>`,
      );
    for (const style of [
      '.a { fill: light-dark(#000, #fff) }',
      ':root { color-scheme: light dark } .a { fill: CanvasText }',
      '@media (prefers-color-scheme: dark) { .a { fill: #fff } }',
    ]) {
      expect(await classifyImage(svg(style))).toMatchObject({
        decision: 'skip',
        reason: 'already-themed',
      });
    }
    expect((await classifyImage(svg('.a { fill: #000 }'))).reason).not.toBe('already-themed');
  });

  it('detects SVG by content even with an XML prolog', async () => {
    const svg = Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64"/></svg>',
    );
    expect((await classifyImage(svg)).kind).toBe('svg');
  });
});

describe('metrics', () => {
  const solid = async (background: string, width = 64, height = 64) => {
    const { data, info } = await sharp({ create: { width, height, channels: 4, background } })
      .raw()
      .toBuffer({ resolveWithObject: true });
    return measure({ data, width: info.width, height: info.height });
  };

  it('measures a white image as light, flat and uniform', async () => {
    const m = await solid('#ffffff');
    expect(m).toMatchObject({
      visibleShare: 1,
      borderLightShare: 1,
      borderDarkShare: 0,
      lightShare: 1,
      darkShare: 0,
      flatShare: 1,
      photoTiles: 0,
      colors90: 1,
    });
  });

  it('measures a transparent image as invisible', async () => {
    const m = await solid('#00000000');
    expect(m.visibleShare).toBe(0);
    expect(m.borderTransparentShare).toBe(1);
  });

  it('tells dark content that stands alone from a shadow next to bright content', async () => {
    const render = async (svg: string) => {
      const { data, info } = await sharp(Buffer.from(svg))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      return measure({ data, width: info.width, height: info.height });
    };
    const open = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="128">';
    // a red block with a black shadow peeking out below and to the right
    const shadow = await render(
      `${open}<rect x="38" y="38" width="148" height="56" fill="#000"/>` +
        `<rect x="32" y="32" width="148" height="56" fill="#e02020"/></svg>`,
    );
    expect(shadow.dimShare).toBeGreaterThan(0.1);
    expect(shadow.standaloneDimShare).toBe(0);
    // a red mark and, apart from it, a black bar
    const alone = await render(
      `${open}<rect x="0" y="32" width="64" height="64" fill="#e02020"/>` +
        `<rect x="96" y="32" width="160" height="64" fill="#000"/></svg>`,
    );
    expect(alone.standaloneDimShare).toBe(1);
    // nothing dark at all
    expect((await solid('#e02020')).standaloneDimShare).toBe(0);
  });

  it('separates photographic tiles from compressed hard edges', () => {
    expect(isPhotoTile(0.7, 0.0, 0.2)).toBe(true); // texture
    expect(isPhotoTile(0.7, 0.0, 0.9)).toBe(true); // fine noise around one color
    expect(isPhotoTile(0.6, 0.1, 0.8)).toBe(false); // text with JPEG ringing
    expect(isPhotoTile(0.2, 0.1, 0.8)).toBe(false); // clean text
    expect(isPhotoTile(0.0, 0.0, 1.0)).toBe(false); // flat fill
  });
});

describe('decide', () => {
  const base: ImageMetrics = {
    width: 800,
    height: 600,
    visibleShare: 1,
    borderTransparentShare: 0,
    borderLightShare: 1,
    borderDarkShare: 0,
    borderUniformity: 1,
    lightShare: 0.9,
    darkShare: 0.05,
    dimShare: 0.05,
    standaloneDimShare: 1,
    vividShare: 0.02,
    meanLightness: 0.92,
    top8Share: 0.97,
    colors90: 2,
    flatShare: 0.95,
    softShare: 0.02,
    sharpShare: 0.03,
    tiles: 450,
    photoTiles: 0,
    photoTileShare: 0,
  };
  const with_ = (patch: Partial<ImageMetrics>) => decide({ ...base, ...patch });

  it('converts a clean light graphic with full confidence', () => {
    expect(with_({})).toMatchObject({
      decision: 'convert',
      reason: 'light-background',
      confidence: 1,
    });
  });

  it('is conservative: weak light-background evidence becomes uncertain', () => {
    expect(with_({ borderLightShare: 0.72, lightShare: 0.42 })).toMatchObject({
      decision: 'skip',
      reason: 'uncertain',
    });
    expect(with_({ borderLightShare: 0.6 })).toMatchObject({
      decision: 'skip',
      reason: 'uncertain',
    });
    expect(with_({ flatShare: 0.4 })).toMatchObject({ decision: 'skip', reason: 'uncertain' });
  });

  it('lets photographic content win over everything else', () => {
    expect(with_({ photoTiles: 300, photoTileShare: 0.67 })).toMatchObject({
      decision: 'skip',
      reason: 'photo',
    });
    expect(with_({ photoTiles: 20, photoTileShare: 0.044 })).toMatchObject({
      decision: 'skip',
      reason: 'mixed-content',
    });
  });

  it('does not call one or two noisy tiles mixed content, but trusts the image less', () => {
    const got = with_({ photoTiles: 2, photoTileShare: 0.0044 });
    expect(got.decision).toBe('convert');
    expect(got.confidence).toBeLessThan(1);
  });

  it('confidence never decreases as the evidence gets stronger', () => {
    let previous = 0;
    for (let light = 0.4; light <= 1.0001; light += 0.05) {
      const c = with_({ lightShare: light }).confidence;
      expect(c).toBeGreaterThanOrEqual(previous);
      previous = c;
    }
  });

  it('treats transparent images by how their content reads on a dark page', () => {
    const floating = {
      borderTransparentShare: 1,
      visibleShare: 0.2,
      borderLightShare: 0,
      lightShare: 0,
    };
    expect(with_({ ...floating, dimShare: 0.95, darkShare: 0.95 })).toMatchObject({
      decision: 'convert',
      reason: 'dark-on-transparent',
    });
    expect(with_({ ...floating, dimShare: 0.02, darkShare: 0.01 })).toMatchObject({
      decision: 'skip',
      reason: 'theme-neutral',
    });
    // light content on a transparent canvas reads on both pages; `already-dark`
    // is for images whose own background is dark
    expect(with_({ ...floating, dimShare: 0, darkShare: 0, lightShare: 0.9 })).toMatchObject({
      decision: 'skip',
      reason: 'theme-neutral',
    });
    // dark outlines plus light areas: could be a mascot or a sticker, do not guess
    expect(with_({ ...floating, dimShare: 0.5, darkShare: 0.5, lightShare: 0.4 })).toMatchObject({
      decision: 'skip',
      reason: 'uncertain',
    });
    // the dark part is a shadow or outline of bright content, which already
    // reads on a dark page: inverting it would only damage the image
    expect(
      with_({ ...floating, dimShare: 0.55, darkShare: 0.4, standaloneDimShare: 0.4 }),
    ).toMatchObject({ decision: 'skip', reason: 'uncertain' });
    expect(
      with_({ ...floating, dimShare: 0.55, darkShare: 0.4, standaloneDimShare: 0.95 }),
    ).toMatchObject({ decision: 'convert', reason: 'dark-on-transparent' });
    // some dark content and many colors: not clearly a logo
    expect(with_({ ...floating, dimShare: 0.3, darkShare: 0.3, top8Share: 0.5 })).toMatchObject({
      decision: 'skip',
      reason: 'uncertain',
    });
  });

  describe('with the region analysis of the selective engine', () => {
    const regions: RegionMetrics = {
      keptShare: 0,
      keptVividShare: 0,
      keptPictureShare: 0,
      keptFigureShare: 0,
      pictures: 0,
      uncleanPictureShare: 0,
      paperShare: 0.9,
      inkShare: 0.05,
      inkThinShare: 0.04,
      inkEntangledShare: 0,
      inkStandaloneShare: 0.05,
      shadowShare: 0,
      paleTextureShare: 0,
      inkPieces: 200,
      canvasRimLightShare: 0,
      photoTilesOutside: 0,
      flatShare: 0.95,
    };
    const photoTiles = { photoTiles: 90, photoTileShare: 0.2 };
    const pictures = { keptShare: 0.2, keptPictureShare: 0.2, pictures: 1, paperShare: 0.75 };
    const withRegions = (patch: Partial<ImageMetrics>, r: Partial<RegionMetrics> = {}) =>
      decide({ ...base, ...patch, regions: { ...regions, ...r } });

    it('converts when every picture is kept and separates cleanly', () => {
      expect(withRegions(photoTiles, pictures)).toMatchObject({
        decision: 'convert',
        reason: 'light-background',
      });
    });

    it('skips when a picture does not separate cleanly', () => {
      const got = withRegions(photoTiles, { ...pictures, uncleanPictureShare: 0.02 });
      expect(got).toMatchObject({ decision: 'skip', reason: 'mixed-content' });
      expect(got.detail).toContain('does not separate cleanly');
    });

    it('skips when light textured patches could be pictures that were missed', () => {
      const got = withRegions({}, { paleTextureShare: 0.01 });
      expect(got).toMatchObject({ decision: 'skip', reason: 'mixed-content' });
      expect(got.detail).toContain('light textured areas');
      // A trace of it (the cut-off end of a shadow) is not enough.
      expect(withRegions({}, { paleTextureShare: 0.001 }).decision).toBe('convert');
    });

    it('skips when the variant would lose text or lines, and says so', () => {
      const got = withRegions({ contrast: { strongEdges: 5000, lostShare: 0.08 } });
      expect(got).toMatchObject({ decision: 'skip', reason: 'uncertain' });
      expect(got.detail).toContain('would lose contrast');
      expect(got.detail).toContain('8%');
      expect(got.confidence).toBeGreaterThanOrEqual(CONFIDENCE_THRESHOLD);
      // A trace of it (a hairline that merges with a kept edge) is not enough.
      expect(withRegions({ contrast: { strongEdges: 5000, lostShare: 0.01 } }).decision).toBe(
        'convert',
      );
    });

    it('skips when photographic content lies outside the kept regions', () => {
      const got = withRegions(photoTiles, { ...pictures, photoTilesOutside: 30 });
      expect(got).toMatchObject({ decision: 'skip', reason: 'mixed-content' });
      expect(got.detail).toContain('outside the kept regions');
    });

    it('skips when pictures were found and even one photographic tile is not kept', () => {
      // A grid of small photos of which some were kept and some were not.
      const got = withRegions(photoTiles, { ...pictures, pictures: 13, photoTilesOutside: 1 });
      expect(got).toMatchObject({ decision: 'skip', reason: 'mixed-content' });
      expect(got.detail).toContain('outside the kept regions');
      // Without any picture a stray photographic tile only lowers the confidence.
      expect(
        withRegions({ photoTiles: 1, photoTileShare: 0.002 }, { photoTilesOutside: 1 }),
      ).toMatchObject({ decision: 'convert', reason: 'light-background' });
    });

    it('calls an image that is mostly picture a photo, unless it is a figure on paper', () => {
      const mostly = { keptShare: 0.8, keptPictureShare: 0.8, pictures: 2 };
      const tiles = { photoTiles: 360, photoTileShare: 0.8, lightShare: 0.18 };
      // Two photos side by side with a caption on white paper.
      expect(withRegions(tiles, { ...mostly, paperShare: 0.18, inkShare: 0.005 })).toMatchObject({
        decision: 'convert',
        reason: 'light-background',
      });
      // No caption, or hardly any paper: a photo (with a border).
      expect(withRegions(tiles, { ...mostly, paperShare: 0.18, inkShare: 0 })).toMatchObject({
        decision: 'skip',
        reason: 'photo',
      });
      expect(withRegions(tiles, { ...mostly, paperShare: 0.05, inkShare: 0.01 })).toMatchObject({
        decision: 'skip',
        reason: 'photo',
      });
      // A figure whose picture is not clean is still a photo.
      expect(
        withRegions(tiles, {
          ...mostly,
          paperShare: 0.18,
          inkShare: 0.005,
          uncleanPictureShare: 0.4,
        }),
      ).toMatchObject({ decision: 'skip', reason: 'photo' });
    });

    describe('on a transparent canvas', () => {
      const floating = {
        borderTransparentShare: 1,
        visibleShare: 0.2,
        borderLightShare: 0,
        lightShare: 0.3,
        dimShare: 0.25,
        darkShare: 0.25,
      };
      const boxes = { keptShare: 0.75, keptVividShare: 0.75, paperShare: 0.005, inkPieces: 5 };

      it('converts colored boxes with connectors and text standing on the canvas', () => {
        // Most of the ink is the outline of the boxes; a little stands alone.
        expect(
          withRegions(floating, {
            ...boxes,
            inkShare: 0.24,
            inkEntangledShare: 0.2,
            inkStandaloneShare: 0.03,
          }),
        ).toMatchObject({ decision: 'convert', reason: 'dark-on-transparent' });
      });

      it('leaves a bright mark alone when its only dark part is an outline or shadow', () => {
        expect(
          withRegions(floating, {
            ...boxes,
            inkShare: 0.24,
            inkEntangledShare: 0.24,
            inkStandaloneShare: 0,
          }),
        ).toMatchObject({ decision: 'skip', reason: 'uncertain' });
        expect(
          withRegions(floating, {
            ...boxes,
            keptShare: 1,
            keptVividShare: 1,
            inkShare: 0,
            inkStandaloneShare: 0,
          }),
        ).toMatchObject({ decision: 'skip', reason: 'theme-neutral' });
      });

      it('tells a diagram with light panels from a mascot by its text', () => {
        const lightBody = {
          keptShare: 0.1,
          paperShare: 0.7,
          inkShare: 0.1,
          inkStandaloneShare: 0.08,
        };
        expect(withRegions(floating, { ...lightBody, inkPieces: 300 })).toMatchObject({
          decision: 'convert',
          reason: 'light-background',
          detail: 'light panels and text on a transparent canvas',
        });
        expect(withRegions(floating, { ...lightBody, inkPieces: 8 })).toMatchObject({
          decision: 'skip',
          reason: 'uncertain',
        });
      });

      it('does not call an image neutral while ink stands alone on the canvas', () => {
        expect(
          withRegions(floating, { keptShare: 0.1, paperShare: 0.8, inkShare: 0.05, inkPieces: 8 }),
        ).toMatchObject({ decision: 'skip', reason: 'uncertain' });
      });
    });
  });
});
