// The tone of ink on a transparent canvas (SPEC 4.3) as a color function.
import { describe, expect, it } from 'vitest';
import { createBaseMapping } from '../src/color/base.js';
import { createCanvasTone, KNEE_SHARE, WHITE_CONTRAST } from '../src/color/canvas.js';
import { relativeLuminance8 } from '../src/color/oklab.js';
import { createDarkTransform, DEFAULT_BG, DEFAULT_FG, type Rgb8 } from '../src/color/transform.js';

const WHITE: Rgb8 = [255, 255, 255];
const contrast = (a: Rgb8, b: Rgb8): number => {
  const la = relativeLuminance8(a[0], a[1], a[2]);
  const lb = relativeLuminance8(b[0], b[1], b[2]);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
/** Hue angle in degrees, enough to tell a brown from a blue. */
const hueOf = ([r, g, b]: Rgb8): number =>
  (Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180) / Math.PI;
const hueDistance = (a: Rgb8, b: Rgb8): number => {
  const d = Math.abs(hueOf(a) - hueOf(b)) % 360;
  return Math.min(d, 360 - d);
};

interface Page {
  name: string;
  bg: Rgb8;
  fg: Rgb8;
}
const PAGES: Page[] = [
  { name: 'default', bg: DEFAULT_BG, fg: DEFAULT_FG },
  { name: 'dimmed', bg: [0x22, 0x27, 0x2e], fg: [0xad, 0xba, 0xc7] },
  { name: 'black and white', bg: [0, 0, 0], fg: [255, 255, 255] },
  { name: 'nord', bg: [0x2e, 0x34, 0x40], fg: [0xec, 0xef, 0xf4] },
];

/** Both color engines: a color, its normal dark tone and its tone on the canvas. */
function engines({ bg, fg }: Page) {
  const base = createBaseMapping({ bg, fg });
  const uniform = createDarkTransform({ bg, fg });
  const tones = createCanvasTone(bg, fg)!;
  return [
    {
      engine: 'selective',
      normal: (c: Rgb8): Rgb8 => base.rgb8(c[0], c[1], c[2]),
      onCanvas: (c: Rgb8): Rgb8 => tones.rgb8(c, base.rgb8(c[0], c[1], c[2]), true),
    },
    {
      engine: 'uniform',
      normal: (c: Rgb8): Rgb8 => uniform.rgb8(c[0], c[1], c[2]),
      onCanvas: (c: Rgb8): Rgb8 => tones.rgb8(c, uniform.rgb8(c[0], c[1], c[2]), false),
    },
  ];
}

/** Every gray, and a grid of colors. */
const GRAYS = Array.from({ length: 256 }, (_, v): Rgb8 => [v, v, v]);
const LEVELS = Array.from({ length: 16 }, (_, k) => k * 17);
const COLORS: Rgb8[] = LEVELS.flatMap((r) =>
  LEVELS.flatMap((g) => LEVELS.map((b): Rgb8 => [r, g, b])),
);

describe('createCanvasTone', () => {
  it('has its limits where SPEC 4.3 puts them with the default colors', () => {
    const tones = createCanvasTone(DEFAULT_BG, DEFAULT_FG)!;
    expect(tones.top).toBeCloseTo(6.2, 1);
    expect(tones.knee).toBeGreaterThan(4.5);
    expect(tones.knee).toBeLessThan(4.6);
    // The top is by definition the lightest tone with 3.05:1 on white.
    const page = relativeLuminance8(...DEFAULT_BG) + 0.05;
    expect(1.05 / (tones.top * page)).toBeCloseTo(WHITE_CONTRAST, 6);
  });

  describe.each(PAGES)('$name colors', (page) => {
    const both = engines(page);

    it.each(both)('$engine: the grays stay in order', ({ onCanvas }) => {
      let last = Infinity;
      for (const gray of GRAYS) {
        const y = relativeLuminance8(...onCanvas(gray));
        expect(y, `gray ${gray[0]}`).toBeLessThanOrEqual(last);
        last = y;
      }
      // Not by being all alike: black and a middle gray are far apart.
      const spread = contrast(onCanvas([0, 0, 0]), onCanvas([200, 200, 200]));
      expect(spread).toBeGreaterThan(1.8);
    });

    it.each(both)('$engine: what read on white still does', ({ onCanvas }) => {
      const weak: string[] = [];
      for (const color of [...GRAYS, ...COLORS]) {
        if (contrast(color, WHITE) < 3) continue;
        const tone = onCanvas(color);
        if (contrast(tone, WHITE) < 3) weak.push(`${color.join()} -> ${tone.join()}`);
      }
      expect(weak).toEqual([]);
    });

    it.each(both)('$engine: only tones above the knee move, and not below it', (engine) => {
      const { knee } = createCanvasTone(page.bg, page.fg)!;
      for (const color of [...GRAYS, ...COLORS]) {
        const normal = engine.normal(color);
        const tone = engine.onCanvas(color);
        if (contrast(normal, page.bg) <= knee) expect(tone, color.join()).toEqual([...normal]);
        else expect(contrast(tone, page.bg), color.join()).toBeGreaterThan(knee * 0.985);
        // Never lighter than the normal tone, but for rounding.
        expect(relativeLuminance8(...tone)).toBeLessThanOrEqual(
          relativeLuminance8(...normal) + 0.004,
        );
      }
    });
  });

  it('reads on both pages with the default colors: black 3:1 on white and 6:1 on the page', () => {
    for (const { normal, onCanvas } of engines(PAGES[0]!)) {
      const black = onCanvas([0, 0, 0]);
      expect(contrast(black, WHITE)).toBeGreaterThanOrEqual(3);
      expect(contrast(black, DEFAULT_BG)).toBeGreaterThan(6);
      for (const color of [...GRAYS, ...COLORS]) {
        // 4.5:1 for every color whose normal dark tone reaches it.
        if (contrast(normal(color), DEFAULT_BG) >= 4.5)
          expect(contrast(onCanvas(color), DEFAULT_BG), color.join()).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('puts the contrast on white first where no tone can satisfy both pages', () => {
    // On a lighter page the range moves down, and with it the contrast there.
    const tones = createCanvasTone([0x2e, 0x34, 0x40], [0xec, 0xef, 0xf4])!;
    expect(tones.top).toBeLessThan(4.5);
    expect(tones.knee).toBeCloseTo(tones.top * KNEE_SHARE, 6);
    const [{ onCanvas }] = engines(PAGES[3]!) as [ReturnType<typeof engines>[0]];
    expect(contrast(onCanvas([0, 0, 0]), WHITE)).toBeGreaterThanOrEqual(3);
  });

  it('is not needed when --fg reads on white already, or --bg is not dark', () => {
    expect(createCanvasTone(DEFAULT_BG, [0x8b, 0x94, 0x9e])).toBeNull();
    expect(createCanvasTone([0x80, 0x80, 0x80], WHITE)).toBeNull();
  });

  it('keeps the hue of dark colors instead of washing them out', () => {
    const [selective, uniform] = engines(PAGES[0]!) as [
      ReturnType<typeof engines>[0],
      ReturnType<typeof engines>[0],
    ];
    const dark: [string, Rgb8][] = [
      ['brown', [88, 67, 56]],
      ['navy', [13, 33, 146]],
      ['dark green', [0, 77, 38]],
      ['maroon', [110, 15, 25]],
    ];
    for (const { normal, onCanvas } of [selective, uniform]) {
      for (const [name, color] of dark) {
        const tone = onCanvas(color);
        expect(hueDistance(tone, color), name).toBeLessThan(20);
        // More of a color than the normal tone, which is washed toward `--fg`.
        const saturation = (c: Rgb8) => 1 - Math.min(...c) / Math.max(...c);
        expect(saturation(tone), name).toBeGreaterThan(saturation(normal(color)));
        expect(contrast(tone, WHITE), name).toBeGreaterThanOrEqual(3);
        expect(contrast(tone, DEFAULT_BG), name).toBeGreaterThan(4.45);
      }
    }
  });

  it('does not darken a vivid color that the base mapping kept', () => {
    // Weak on white before and after: no weaker than in the original.
    const [selective] = engines(PAGES[0]!) as [ReturnType<typeof engines>[0]];
    for (const vivid of [
      [0xfb, 0xbc, 0x05],
      [0xff, 0xd4, 0x00],
      [0x00, 0xe5, 0xff],
    ] as Rgb8[])
      expect(selective.onCanvas(vivid)).toEqual([...selective.normal(vivid)]);
  });
});
