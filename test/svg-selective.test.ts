import { describe, expect, it } from 'vitest';
import { createBaseMapping } from '../src/color/base.js';
import { classifyImage } from '../src/classify/index.js';
import { convertImage } from '../src/convert.js';
import { createDarkTransform } from '../src/color/transform.js';
import type { RgbaImage } from '../src/raster/pixels.js';
import { analyzeRegions } from '../src/raster/regions.js';
import { convertSvg } from '../src/svg/selective.js';
import { rewriteSvg, transformSvg } from '../src/svg/transform.js';
import { fixtureText } from './helpers.js';

const t = createDarkTransform();
const base = createBaseMapping();
const hex = (rgb: readonly number[]) =>
  '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
const svg = (body: string, size = 'width="480" height="160" viewBox="0 0 480 160"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${size}>${body}</svg>`;
/** Rows of short bars: a stand-in for a wordmark or lines of text. */
const bars = (x: number, y: number, rows: number, attrs: string) =>
  Array.from({ length: rows }, (_, r) =>
    Array.from(
      { length: 10 },
      (_, k) => `<rect x="${x + k * 22}" y="${y + r * 26}" width="14" height="16" ${attrs}/>`,
    ).join(''),
  ).join('');

describe('rewriteSvg: color slots', () => {
  it('numbers every color in document order and implied blacks last', () => {
    const source = svg(
      '<style>.a{fill:#102030;stroke:red}</style>' +
        '<rect class="a" width="10" height="10"/>' +
        '<rect fill="#abcdef" style="stroke:rgba(1,2,3,0.5)" width="10" height="10"/>' +
        '<linearGradient id="g"><stop offset="0"/><stop offset="1" stop-color="#fff"/></linearGradient>',
    );
    const seen: number[] = [];
    const result = rewriteSvg(source, (rgb, slot) => {
      seen.push(slot);
      return rgb;
    });
    expect(seen).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(result.slots.map((s) => hex(s.rgb))).toEqual([
      '#102030',
      '#ff0000',
      '#abcdef',
      '#010203',
      '#ffffff',
      // The default fill of the root, then the stop without a color.
      '#000000',
      '#000000',
    ]);
    expect(result.slots.map((s) => s.gradient)).toEqual([
      false,
      false,
      false,
      false,
      true,
      false,
      true,
    ]);
    expect(result.slots[3]?.translucent).toBe(true);
    expect(result.slots.every((s) => s.used)).toBe(true);
    expect(result.animatesColor).toBe(false);
  });

  it('leaves a color exactly as written when the mapper returns null', () => {
    const source = svg(
      '<rect fill="Tomato" width="10" height="10"/><rect fill="#ABC" width="10" height="10"/>',
    );
    const result = rewriteSvg(source, (_rgb, slot) => (slot === 1 ? [1, 2, 3] : null));
    // Nothing but the one color changed; the implied black stays implied.
    expect(result.svg).toBe(source.replace('#ABC', '#010203'));
  });

  it('marks colors that do not reach the output as unused', () => {
    const source = svg(
      '<mask id="m"><rect style="fill:#fff" width="10" height="10"/></mask>' +
        '<rect fill="#123456" mask="url(#m)" width="10" height="10"/>',
    );
    const result = rewriteSvg(source, (rgb) => rgb);
    expect(result.slots.map((s) => [hex(s.rgb), s.used])).toEqual([
      ['#ffffff', false],
      ['#123456', true],
      ['#000000', true],
    ]);
  });

  it('adds root attributes only where the root has none', () => {
    const source = svg('<rect width="10" height="10"/>').replace(
      '<svg ',
      '<svg shape-rendering="auto" ',
    );
    const result = rewriteSvg(source, () => null, {
      rootAttributes: { 'shape-rendering': 'crispEdges', 'text-rendering': 'optimizeSpeed' },
    });
    expect(result.svg).toContain('shape-rendering="auto"');
    expect(result.svg).not.toContain('crispEdges');
    expect(result.svg).toContain('text-rendering="optimizeSpeed"');
  });

  it('reports color animations', () => {
    const source = svg(
      '<rect width="10" height="10" fill="#000"><animate attributeName="fill" values="#000;#f00"/></rect>',
    );
    expect(rewriteSvg(source, (rgb) => rgb).animatesColor).toBe(true);
  });

  it('gives transformSvg the output it always had', async () => {
    for (const name of ['svg-attributes.svg', 'svg-style-block.svg', 'svg-gradient.svg']) {
      const source = await fixtureText(name);
      const viaSlots = rewriteSvg(source, (rgb) => t.rgb8(rgb[0], rgb[1], rgb[2]));
      expect(viaSlots.svg, name).toBe(transformSvg(source, t).svg);
    }
  });
});

describe('convertSvg: selective', () => {
  const MARK = '<path fill="#ff5fa2" d="M20 30h110v100h-110z"/>';

  it('keeps a vivid mark exactly as written and lightens the wordmark', async () => {
    const source = svg(MARK + bars(170, 40, 3, 'fill="#3a3a5c"'));
    const result = await convertSvg(source, t);
    expect(result.engine).toMatchObject({ engine: 'selective', keptSlots: 1, locatedShare: 1 });
    const mapped = hex(base.rgb8(0x3a, 0x3a, 0x5c));
    // Nothing else changed, but for the default fill: no pixel shows it, so
    // it is stated light on the root like any color that is not kept.
    expect(result.svg).toBe(
      source.replaceAll('#3a3a5c', mapped).replace('<svg ', `<svg fill="${hex(base.fg)}" `),
    );
    expect(result.svg).toContain('fill="#ff5fa2"');
  });

  it('keeps a light mark on the canvas whole, dark details included', async () => {
    // A light robot face with dark eyes, next to a dark wordmark. Each has
    // colors of its own.
    const face =
      '<rect fill="#d2d6d7" x="20" y="20" width="120" height="120" rx="20"/>' +
      '<circle fill="#161622" cx="55" cy="75" r="18"/><circle fill="#161623" cx="105" cy="75" r="18"/>';
    const source = svg(face + bars(170, 40, 3, 'fill="#3f4652"'));
    const result = await convertSvg(source, t);
    expect(result.engine).toMatchObject({
      engine: 'selective',
      canvasIslands: true,
      keptSlots: 3,
    });
    expect(result.svg).toBe(
      source
        .replaceAll('#3f4652', hex(base.rgb8(0x3f, 0x46, 0x52)))
        .replace('<svg ', `<svg fill="${hex(base.fg)}" `),
    );
  });

  it('falls back to the plain raster rules when the mark shares a color with the wordmark', async () => {
    const face = (x: number, y: number, side: number) =>
      '<style>.d{fill:#161622}.l{fill:#d2d6d7}.b{fill:#5173f1}</style>' +
      `<rect class="l" x="${x}" y="${y}" width="${side}" height="${side}" rx="12"/>` +
      `<circle class="d" cx="${x + side * 0.3}" cy="${y + side / 2}" r="${side * 0.15}"/>` +
      `<circle class="d" cx="${x + side * 0.7}" cy="${y + side / 2}" r="${side * 0.15}"/>` +
      `<circle class="b" cx="${x + side - 14}" cy="${y + 14}" r="8"/>`;
    const wordmark = bars(130, 15, 5, 'class="d"').replaceAll('width="14"', 'width="19"');
    const source = svg(face(20, 40, 80) + wordmark + bars(360, 15, 5, 'class="b"'));
    const result = await convertSvg(source, t);
    expect(result.engine).toMatchObject({ engine: 'selective', canvasIslands: false });
    // The blue stays, dark and light both take the base mapping.
    expect(result.svg).toContain('.b{fill:#5173f1}');
    expect(result.svg).toContain(`.d{fill:${hex(base.rgb8(0x16, 0x16, 0x22))}}`);
    expect(result.svg).toContain(`.l{fill:${hex(base.rgb8(0xd2, 0xd6, 0xd7))}}`);
    // Such an image is mostly a wordmark: it is converted.
    const verdict = await classifyImage(Buffer.from(source));
    expect(verdict).toMatchObject({ decision: 'convert', reason: 'dark-on-transparent' });
    expect(verdict.detail).toContain('wordmark');
    expect(verdict.metrics?.svg).toMatchObject({ engine: 'selective', canvasIslands: false });

    // With a mark as large as the wordmark the mark would suffer: skipped.
    const large = svg(face(20, 20, 120) + bars(170, 40, 3, 'class="d"'));
    expect(await classifyImage(Buffer.from(large))).toMatchObject({
      decision: 'skip',
      reason: 'uncertain',
    });
  });

  it('maps paper and ink of an opaque drawing and keeps a vivid chip with its label', async () => {
    const source = svg(
      '<rect width="480" height="160" fill="#ffffff"/>' +
        bars(20, 20, 2, 'fill="#111111"') +
        '<rect x="260" y="30" width="200" height="100" fill="#ffd400"/>' +
        bars(275, 50, 2, 'fill="#101010"'),
    );
    const result = await convertSvg(source, t);
    expect(result.engine.engine).toBe('selective');
    expect(result.svg).toContain(`fill="${hex(base.bg)}"`);
    expect(result.svg).toContain(`fill="${hex(base.rgb8(0x11, 0x11, 0x11))}"`);
    // The chip and the label on it are untouched.
    expect(result.svg).toContain('fill="#ffd400"');
    expect(result.svg).toContain('fill="#101010"');
  });

  it('is deterministic', async () => {
    const source = await fixtureText('svg-attributes.svg');
    const a = await convertSvg(source, t);
    const b = await convertSvg(source, t);
    expect(a.svg).toBe(b.svg);
    expect(a.engine).toEqual(b.engine);
  });
});

describe('convertSvg: fallback to the uniform color function', () => {
  const uniform = (source: string) => transformSvg(source, t).svg;

  it('when one color paints both a kept region and the page', async () => {
    // One rule colors the label on the chip and the text on the page.
    const source = svg(
      '<style>.t{fill:#101010}</style><rect width="480" height="160" fill="#ffffff"/>' +
        bars(20, 20, 4, 'class="t"') +
        '<rect x="260" y="30" width="200" height="100" fill="#ffd400"/>' +
        bars(275, 50, 2, 'class="t"'),
    );
    const result = await convertSvg(source, t);
    expect(result.engine).toMatchObject({ engine: 'uniform' });
    expect(result.engine.fallback).toContain('both kept and mapped');
    expect(result.svg).toBe(uniform(source));
  });

  it('when gradients hide which color paints what', async () => {
    const source = await fixtureText('svg-gradient.svg');
    const result = await convertSvg(source, t);
    expect(result.engine.engine).toBe('uniform');
    expect(result.engine.fallback).toContain('could not be located');
    expect(result.engine.locatedShare).toBeLessThan(0.85);
    expect(result.svg).toBe(uniform(source));
  });

  it('when colors are animated', async () => {
    const source = svg(
      '<rect width="100" height="100" fill="#000"><animate attributeName="fill" values="#000;#f00" dur="1s"/></rect>',
    );
    const result = await convertSvg(source, t);
    expect(result.engine).toMatchObject({ engine: 'uniform', fallback: 'animated colors' });
    expect(result.svg).toBe(uniform(source));
  });

  it('when the SVG cannot be rewritten safely, without rendering it', async () => {
    const source = await fixtureText('svg-foreign-object.svg');
    const result = await convertSvg(source, t);
    expect(result.engine.engine).toBe('uniform');
    expect(result.unsafe).toContain('foreign-object');
    expect(result.raster).toBeUndefined();
  });
});

describe('SVG conversion through the public entry points', () => {
  it('convertImage uses the selective transform, or v1 when asked for `uniform`', async () => {
    const source = svg(
      '<path fill="#ff5fa2" d="M20 30h110v100h-110z"/>' + bars(170, 40, 3, 'fill="#3a3a5c"'),
    );
    const selective = (await convertImage(Buffer.from(source), t)).data.toString('utf8');
    expect(selective).toContain('fill="#ff5fa2"');
    const v1 = (await convertImage(Buffer.from(source), t, { engine: 'uniform' })).data.toString(
      'utf8',
    );
    expect(v1).toBe(transformSvg(source, t).svg);
    expect(v1).not.toContain('fill="#ff5fa2"');
  });

  it('classifies with the raster rules and records the engine', async () => {
    const mark = svg(
      '<path fill="#ff5fa2" d="M20 30h110v100h-110z"/>' + bars(170, 40, 3, 'fill="#3a3a5c"'),
    );
    const converted = await classifyImage(Buffer.from(mark));
    expect(converted).toMatchObject({ decision: 'convert', reason: 'dark-on-transparent' });
    expect(converted.metrics?.svg).toMatchObject({ engine: 'selective', keptSlots: 1 });
    expect(converted.metrics?.regions?.keptVividShare).toBeGreaterThan(0.3);
    expect(converted.metrics?.contrast?.lostShare).toBe(0);

    // A vivid mark alone reads on any page.
    const neutral = await classifyImage(
      Buffer.from(svg('<path fill="#ff5fa2" d="M20 30h110v100h-110z"/>')),
    );
    expect(neutral).toMatchObject({ decision: 'skip', reason: 'theme-neutral' });

    // A light mascot with dark details and no wordmark is kept whole: nothing to convert.
    const mascot = await classifyImage(
      Buffer.from(
        svg(
          '<rect fill="#f4f4f4" x="20" y="20" width="120" height="120" rx="20"/>' +
            '<circle fill="#161622" cx="55" cy="75" r="18"/><circle fill="#161623" cx="105" cy="75" r="18"/>',
        ),
      ),
    );
    expect(mascot.decision).toBe('skip');
    expect(mascot.metrics?.regions?.inkStandaloneShare).toBe(0);

    // The uniform function is judged without region metrics, as before.
    const gradient = await classifyImage(Buffer.from(await fixtureText('svg-gradient.svg')));
    expect(gradient.metrics?.svg?.engine).toBe('uniform');
    expect(gradient.metrics?.regions).toBeUndefined();
  });
});

describe('analyzeRegions: canvas islands', () => {
  function canvas(width: number, height: number): RgbaImage {
    return { data: Buffer.alloc(width * height * 4), width, height };
  }
  function rect(image: RgbaImage, x: number, y: number, w: number, h: number, c: number[]) {
    for (let yy = y; yy < y + h; yy++)
      for (let xx = x; xx < x + w; xx++)
        image.data.set([c[0]!, c[1]!, c[2]!, 255], (yy * image.width + xx) * 4);
  }
  const at = (image: RgbaImage, x: number, y: number) => y * image.width + x;

  const scene = () => {
    const image = canvas(320, 120);
    rect(image, 10, 10, 100, 100, [235, 235, 235]); // a light body on the canvas
    rect(image, 40, 40, 20, 20, [20, 20, 20]); // a dark eye inside it
    rect(image, 150, 40, 60, 12, [20, 20, 20]); // dark text on the canvas
    rect(image, 230, 20, 80, 80, [20, 20, 20]); // a dark badge on the canvas...
    rect(image, 250, 50, 40, 12, [250, 250, 250]); // ...with a light label
    return image;
  };

  it('keeps what lies on the canvas and reads on a dark page, with what it encloses', () => {
    const image = scene();
    const plan = analyzeRegions(image, base, { canvasIslands: true });
    expect(plan.kind[at(image, 20, 20)]).toBe(1);
    expect(plan.kind[at(image, 50, 50)]).toBe(1);
    // Dark content on the canvas is mapped, and so is a light label that
    // only reads because of the dark badge around it.
    expect(plan.kind[at(image, 160, 45)]).toBe(0);
    expect(plan.kind[at(image, 240, 30)]).toBe(0);
    expect(plan.kind[at(image, 260, 55)]).toBe(0);
    expect(plan.stats.inkStandalone).toBe(60 * 12 + 80 * 80 - 40 * 12);
  });

  it('is off by default, and for an image that is mostly covered', () => {
    const image = scene();
    expect(analyzeRegions(image, base).kind[at(image, 20, 20)]).toBe(0);
    const panel = canvas(200, 120);
    rect(panel, 10, 10, 180, 100, [245, 245, 245]);
    rect(panel, 30, 40, 100, 10, [20, 20, 20]);
    const plan = analyzeRegions(panel, base, { canvasIslands: true });
    expect(plan.kind[at(panel, 20, 20)]).toBe(0);
  });
});
