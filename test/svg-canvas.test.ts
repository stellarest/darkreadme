// Ink on a transparent canvas (SPEC 4.3) in the markup of an SVG.
import { describe, expect, it } from 'vitest';
import { createBaseMapping } from '../src/color/base.js';
import { createCanvasTone } from '../src/color/canvas.js';
import { createDarkTransform, DEFAULT_BG, DEFAULT_FG } from '../src/color/transform.js';
import { classifyImage } from '../src/classify/index.js';
import { decodeRgba, type RgbaImage } from '../src/raster/pixels.js';
import { convertSvg } from '../src/svg/selective.js';
import { rewriteSvg } from '../src/svg/transform.js';
import { fixtureText } from './helpers.js';

const t = createDarkTransform();
const base = createBaseMapping();
const tones = createCanvasTone(DEFAULT_BG, DEFAULT_FG)!;
type Rgb = [number, number, number];
const hex = (rgb: readonly number[]) =>
  '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
/** The normal dark tone of a color, and its tone on the canvas. */
const normal = (...c: Rgb) => hex(base.rgb8(...c));
const onCanvas = (...c: Rgb) => hex(tones.rgb8(c, base.rgb8(...c), true));

const render = (svg: string) => decodeRgba(Buffer.from(svg));
const at = (image: RgbaImage, x: number, y: number): string => {
  const p = (y * image.width + x) * 4;
  return hex([...image.data.subarray(p, p + 3)]);
};
const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="240" viewBox="0 0 480 240">${body}</svg>`;
/** A light panel over most of the image, with a margin of canvas above and below. */
const PANEL = '<rect x="10" y="32" width="460" height="176" fill="#eef2f6"/>';
const bars = (y: number, attrs: string) =>
  [30, 110, 190, 270].map((x) => `<rect x="${x}" y="${y}" width="60" height="12" ${attrs}/>`);

const INK: Rgb = [0x1f, 0x23, 0x28];

describe('convertSvg: ink on a transparent canvas', () => {
  it('splits a rule that paints labels on the canvas and text in the panel', async () => {
    const source = await fixtureText('svg-canvas-shared.svg');
    const { svg: out, engine } = await convertSvg(source, t);
    // Two rules, .ink and .wire; 14 words and one line lie on the panel.
    expect(engine).toMatchObject({
      engine: 'selective',
      canvasSlots: 2,
      canvasShared: 2,
      canvasPinned: 15,
    });
    expect(out).toContain(`.ink { fill: ${onCanvas(...INK)}; }`);
    expect(out).toContain(`.wire { stroke: ${onCanvas(...INK)}; stroke-width: 3; fill: none; }`);
    expect(out.match(new RegExp(`style="fill:${normal(...INK)}"`, 'g'))).toHaveLength(14);
    expect(out.match(new RegExp(`style="stroke:${normal(...INK)}"`, 'g'))).toHaveLength(1);

    const image = await render(out);
    expect(at(image, 40, 65)).toBe(normal(...INK)); // a word on the panel
    expect(at(image, 200, 120)).toBe(normal(...INK)); // the line on the panel
    expect(at(image, 20, 14)).toBe(onCanvas(...INK)); // a label above it
    expect(at(image, 20, 224)).toBe(onCanvas(...INK)); // a label below it
    expect(at(image, 400, 225)).toBe(onCanvas(...INK)); // the line below it

    // Nothing but colors and the pins has changed.
    const strip = (s: string) => s.replace(/ style="[^"]*"/g, '').replace(/#[0-9a-f]{6}/g, '#');
    expect(strip(out).replace('<svg fill="#" ', '<svg ')).toBe(strip(source));
  });

  it('needs no pin when every color lies on one side', async () => {
    const source = svg(
      PANEL + bars(60, 'fill="#1f2328"').join('') + bars(12, 'fill="#1f2329"').join(''),
    );
    const { svg: out, engine } = await convertSvg(source, t);
    expect(engine).toMatchObject({ engine: 'selective', canvasSlots: 4 });
    expect(engine.canvasShared).toBeUndefined();
    expect(out).toBe(
      source
        .replace('#eef2f6', normal(0xee, 0xf2, 0xf6))
        .replaceAll('#1f2328', normal(...INK))
        .replaceAll('#1f2329', onCanvas(0x1f, 0x23, 0x29))
        .replace('<svg ', `<svg fill="${onCanvas(0, 0, 0)}" `),
    );
  });

  it('gives one element that lies on both sides the canvas tone as a whole', async () => {
    const source = svg(
      PANEL +
        bars(60, 'fill="#1f2329"').join('') +
        // One path draws a label on the canvas and a line of text on the panel.
        '<path fill="#1f2328" d="M30 10h200v14h-200z M30 120h200v14h-200z"/>',
    );
    const { svg: out, engine } = await convertSvg(source, t);
    expect(engine).toMatchObject({ canvasSlots: 1, canvasShared: 1, canvasPinned: 0 });
    expect(out).toContain(`fill="${onCanvas(...INK)}"`);
    expect(out).not.toContain('style=');
    // The guard has looked at what that does to the panel: it still reads.
    const verdict = await classifyImage(Buffer.from(source));
    expect(verdict.decision).toBe('convert');
    expect(verdict.metrics?.contrast?.lostShare).toBe(0);
    expect(verdict.metrics?.lightPage?.lostShare).toBe(0);
  });

  it('pins currentColor as the fill or the stroke that it is', async () => {
    const source = svg(
      `<g color="#1f2328">${PANEL}` +
        bars(60, 'fill="currentColor"').join('') +
        bars(12, 'fill="currentColor"').join('') +
        '<path d="M30 120h400" stroke="currentColor" stroke-width="6" fill="none"/>' +
        '<path d="M300 220h140" stroke="currentColor" stroke-width="6" fill="none"/></g>',
    );
    const { svg: out, engine } = await convertSvg(source, t);
    expect(engine).toMatchObject({ canvasShared: 1, canvasPinned: 5 });
    expect(out).toContain(`<g color="${onCanvas(...INK)}">`);
    const image = await render(out);
    expect(at(image, 40, 65)).toBe(normal(...INK));
    expect(at(image, 200, 120)).toBe(normal(...INK));
    expect(at(image, 40, 18)).toBe(onCanvas(...INK));
    expect(at(image, 400, 220)).toBe(onCanvas(...INK));
  });

  it('covers logos that name no color at all', async () => {
    for (const name of ['svg-default-fill.svg', 'svg-current-color.svg']) {
      const { svg: out } = await convertSvg(await fixtureText(name), t);
      const image = await render(out);
      expect(at(image, 200, name === 'svg-default-fill.svg' ? 28 : 36), name).toBe(
        onCanvas(0, 0, 0),
      );
    }
  });

  it('works on what the uniform function makes of an SVG as well', async () => {
    // Text on a translucent panel: the colors cannot be located, so every
    // slot is judged by itself, and those that were seen are told apart.
    const source = await fixtureText('svg-canvas-translucent.svg');
    const { svg: out, engine } = await convertSvg(source, t);
    expect(engine.engine).toBe('uniform');
    const dark = (...c: Rgb) => hex(tones.rgb8(c, t.rgb8(...c), false));
    const image = await render(out);
    expect(at(image, 40, 65)).toBe(hex(t.rgb8(0, 0, 0))); // on the panel
    expect(at(image, 20, 14)).toBe(dark(0, 0, 0)); // on the canvas
  });

  it('inverts dark ink in full with --bright-ink, as version 0.1.1 did', async () => {
    for (const name of ['svg-canvas-shared.svg', 'svg-default-fill.svg']) {
      const source = await fixtureText(name);
      const { svg: out, canvasInk } = await convertSvg(source, t, { brightInk: true });
      expect(out, name).toBe(rewriteSvg(source, (rgb) => base.rgb8(rgb[0], rgb[1], rgb[2])).svg);
      expect(canvasInk).toBeUndefined();
    }
    const translucent = await fixtureText('svg-canvas-translucent.svg');
    expect((await convertSvg(translucent, t, { brightInk: true })).svg).toBe(
      rewriteSvg(translucent, (rgb) => t.rgb8(rgb[0], rgb[1], rgb[2])).svg,
    );
  });

  it('leaves an SVG without a transparent canvas alone', async () => {
    for (const name of ['svg-attributes.svg', 'svg-style-block.svg', 'svg-gradient.svg']) {
      const source = await fixtureText(name);
      const usual = await convertSvg(source, t);
      expect(usual.engine.canvasSlots, name).toBeUndefined();
      expect(usual.svg, name).toBe((await convertSvg(source, t, { brightInk: true })).svg);
    }
  });

  it('is deterministic', async () => {
    const source = await fixtureText('svg-canvas-shared.svg');
    expect((await convertSvg(source, t)).svg).toBe((await convertSvg(source, t)).svg);
  });
});
