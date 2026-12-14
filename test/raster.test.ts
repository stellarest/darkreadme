import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { createBaseMapping } from '../src/color/base.js';
import { srgb8ToOklab } from '../src/color/oklab.js';
import { createDarkTransform, DEFAULT_BG, DEFAULT_FG } from '../src/color/transform.js';
import { decodeRgba } from '../src/raster/pixels.js';
import { isApng, isLosslessWebp, probeRaster } from '../src/raster/probe.js';
import { analyzeRegions } from '../src/raster/regions.js';
import {
  transformPixels,
  transformPixelsSelective,
  transformRaster,
  UnsupportedImageError,
} from '../src/raster/transform.js';
import { fixture } from './helpers.js';

const t = createDarkTransform();

describe('probeRaster', () => {
  it('detects format from content, not from the name', async () => {
    expect((await probeRaster(await fixture('flowchart-white.png'))).format).toBe('png');
    expect((await probeRaster(await fixture('diagram-jpeg.jpg'))).format).toBe('jpeg');
    expect((await probeRaster(await fixture('diagram-lossy.webp'))).format).toBe('webp');
    expect((await probeRaster(await fixture('animated.gif'))).format).toBe('gif');
  });

  it('detects animation in GIF, WebP and APNG', async () => {
    expect((await probeRaster(await fixture('animated.gif'))).animated).toBe(true);
    expect((await probeRaster(await fixture('animated.webp'))).animated).toBe(true);
    expect((await probeRaster(await fixture('animated.png'))).animated).toBe(true);
    expect(isApng(await fixture('animated.png'))).toBe(true);
    expect(isApng(await fixture('flowchart-white.png'))).toBe(false);
    expect((await probeRaster(await fixture('flowchart-white.png'))).animated).toBe(false);
    expect((await probeRaster(await fixture('diagram-lossless.webp'))).animated).toBe(false);
  });

  it('probes a long animation whose frames together exceed the decoder pixel limit', async () => {
    // 20 frames on a 4000x4000 canvas: 320 million pixels when stacked.
    const frame = [
      [0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00], // graphic control: 100 ms
      [0x2c, 0, 0, 0, 0, 0xa0, 0x0f, 0xa0, 0x0f, 0x00], // a full-canvas image
      [0x02, 0x02, 0x44, 0x01, 0x00], // (truncated) LZW data: probing reads headers only
    ].flat();
    const gif = Buffer.from([
      ...Buffer.from('GIF89a', 'latin1'),
      ...[0xa0, 0x0f, 0xa0, 0x0f, 0x80, 0x00, 0x00], // 4000x4000, 2-color table
      ...[0xff, 0xff, 0xff, 0x00, 0x00, 0x00],
      ...Array.from({ length: 20 }, () => frame).flat(),
      0x3b,
    ]);
    const info = await probeRaster(gif);
    expect(info).toMatchObject({ format: 'gif', width: 4000, height: 4000, animated: true });
  });

  it('reports bit depth, palette and WebP losslessness', async () => {
    expect((await probeRaster(await fixture('diagram-16bit.png'))).bitDepth).toBe(16);
    expect((await probeRaster(await fixture('diagram-palette.png'))).palette).toBe(true);
    expect(isLosslessWebp(await fixture('diagram-lossless.webp'))).toBe(true);
    expect(isLosslessWebp(await fixture('diagram-lossy.webp'))).toBe(false);
  });

  it('reports displayed dimensions for EXIF-rotated JPEGs', async () => {
    const rotated = await sharp({
      create: { width: 40, height: 20, channels: 3, background: '#fff' },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const info = await probeRaster(rotated);
    expect([info.width, info.height]).toEqual([20, 40]);
    const out = await transformRaster(rotated, t);
    expect([out.width, out.height]).toEqual([20, 40]);
  });
});

describe('decodeRgba', () => {
  it('converts an embedded Display P3 profile to sRGB', async () => {
    // The fixture was drawn in sRGB and saved in P3: decoding must give the
    // original sRGB highlighter yellow back, not the raw P3 numbers.
    const p3 = await decodeRgba(await fixture('diagram-p3.png'));
    const srgb = await decodeRgba(await fixture('diagram-highlight.png'));
    const at = (img: typeof p3, x: number, y: number) => [
      ...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3),
    ];
    const yellowSrgb = at(srgb, 340, 80);
    expect(yellowSrgb).toEqual([255, 255, 0]);
    const yellowP3 = at(p3, 340, 80);
    for (let ch = 0; ch < 3; ch++)
      expect(Math.abs((yellowP3[ch] as number) - (yellowSrgb[ch] as number))).toBeLessThanOrEqual(
        3,
      );
    const raw = await sharp(await fixture('diagram-p3.png'), { ignoreIcc: true })
      .raw()
      .toBuffer();
    expect(raw[(80 * 640 + 340) * (raw.length / (640 * 400)) + 2]).toBeGreaterThan(40); // P3 yellow has a blue component
  });
});

describe('transformRaster', () => {
  const lossless = [
    'flowchart-white.png',
    'diagram-palette.png',
    'diagram-16bit.png',
    'diagram-gray.png',
    'diagram-lossless.webp',
  ];

  it.each(lossless)('maps white exactly to bg and keeps format and size: %s', async (name) => {
    const input = await fixture(name);
    const before = await probeRaster(input);
    const out = await transformRaster(input, t);
    const after = await probeRaster(out.data);
    expect(after.format).toBe(before.format);
    expect([after.width, after.height]).toEqual([before.width, before.height]);
    const img = await decodeRgba(out.data);
    expect([...img.data.subarray(0, 4)]).toEqual([...DEFAULT_BG, 255]);
  });

  it.each(['diagram-jpeg.jpg', 'diagram-lossy.webp'])(
    'keeps lossy formats lossy and close to bg: %s',
    async (name) => {
      const input = await fixture(name);
      const before = await probeRaster(input);
      const out = await transformRaster(input, t);
      const after = await probeRaster(out.data);
      expect(after.format).toBe(before.format);
      expect(after.webpLossless).toBe(false);
      expect([after.width, after.height]).toEqual([before.width, before.height]);
      const img = await decodeRgba(out.data);
      for (let ch = 0; ch < 3; ch++)
        expect(Math.abs((img.data[ch] as number) - (DEFAULT_BG[ch] as number))).toBeLessThanOrEqual(
          4,
        );
    },
  );

  it('maps black exactly to fg', async () => {
    const input = await sharp({
      create: { width: 32, height: 32, channels: 3, background: '#000' },
    })
      .png()
      .toBuffer();
    const img = await decodeRgba((await transformRaster(input, t)).data);
    expect([...img.data.subarray(0, 3)]).toEqual([...DEFAULT_FG]);
  });

  it.each(['logo-black-transparent.png', 'diagram-black-transparent.png', 'screenshot-shadow.png'])(
    'preserves the alpha channel byte for byte: %s',
    async (name) => {
      const input = await fixture(name);
      const before = await decodeRgba(input);
      const after = await decodeRgba((await transformRaster(input, t)).data);
      expect(after.data.length).toBe(before.data.length);
      let partial = 0;
      for (let i = 3; i < before.data.length; i += 4) {
        if (before.data[i] !== after.data[i]) throw new Error(`alpha changed at byte ${i}`);
        if ((before.data[i] as number) > 0 && (before.data[i] as number) < 255) partial++;
      }
      expect(partial).toBeGreaterThan(0); // the fixture really has soft edges
    },
  );

  it('keeps anti-aliased text free of halos: every pixel stays between bg and fg', async () => {
    const out = await decodeRgba((await transformRaster(await fixture('text-thin.png'), t)).data);
    const lo = srgb8ToOklab(...DEFAULT_BG).L;
    const hi = srgb8ToOklab(...DEFAULT_FG).L;
    for (let i = 0; i < out.data.length; i += 4) {
      const L = srgb8ToOklab(
        out.data[i] as number,
        out.data[i + 1] as number,
        out.data[i + 2] as number,
      ).L;
      if (L < lo - 0.004 || L > hi + 0.004) throw new Error(`pixel ${i / 4} overshoots: L=${L}`);
    }
  });

  it('maps an anti-aliased edge to the same blend of the new ink and paper', async () => {
    // A 50% coverage pixel between black ink and white paper (gray 128) must
    // become the 50% blend of fg and bg, as if the text had been drawn light
    // on dark in the first place.
    const img = { data: Buffer.from([128, 128, 128, 255]), width: 1, height: 1 };
    transformPixels(img, t);
    for (let ch = 0; ch < 3; ch++) {
      const blend =
        (DEFAULT_FG[ch] as number) +
        ((DEFAULT_BG[ch] as number) - (DEFAULT_FG[ch] as number)) * (128 / 255);
      expect(Math.abs((img.data[ch] as number) - blend)).toBeLessThanOrEqual(0.5);
    }
  });

  it('is deterministic', async () => {
    for (const name of [
      'chart-series.png',
      'diagram-jpeg.jpg',
      'diagram-lossy.webp',
      'logo-black-transparent.png',
    ]) {
      const input = await fixture(name);
      const a = await transformRaster(input, t);
      const b = await transformRaster(input, t);
      expect(a.data.equals(b.data)).toBe(true);
    }
  });

  it('does not produce variants much larger than their source', async () => {
    for (const name of [
      'flowchart-white.png',
      'chart-series.png',
      'ui-light.png',
      'diagram-highlight.png',
      'text-thin.png',
      'diagram-palette.png',
      'diagram-16bit.png',
      'logo-black-transparent.png',
      'diagram-jpeg.jpg',
      'diagram-lossless.webp',
      'diagram-lossy.webp',
    ]) {
      const input = await fixture(name);
      const out = await transformRaster(input, t);
      expect(out.data.length, name).toBeLessThanOrEqual(input.length * 1.3);
    }
  });

  it('writes a large PNG without loss and deterministically', async () => {
    // Above two megapixels the encoder uses a faster setting. More than 256
    // colors, so the truecolor path is the one that is checked.
    const width = 1800;
    const height = 1200;
    const data = Buffer.alloc(width * height * 4, 255);
    for (let y = 100; y < 1100; y++) {
      for (let x = 100; x < 1700; x++) {
        const p = (y * width + x) * 4;
        const bar = Math.floor((x - 100) / 200) % 2 === 0;
        data[p] = bar ? 20 + ((x * 7) % 200) : 255;
        data[p + 1] = bar ? 20 + ((y * 5) % 200) : 255;
        data[p + 2] = bar ? 40 : 255;
      }
    }
    const input = await sharp(data, { raw: { width, height, channels: 4 } })
      .removeAlpha()
      .png()
      .toBuffer();
    const expected = await decodeRgba(input);
    const base = createBaseMapping({ bg: t.options.bg, fg: t.options.fg });
    transformPixelsSelective(expected, base, analyzeRegions(expected, base));
    const out = await transformRaster(input, t);
    const again = await transformRaster(input, t);
    expect(out.data.equals(again.data)).toBe(true);
    expect((await probeRaster(out.data)).format).toBe('png');
    expect((await decodeRgba(out.data)).data.equals(expected.data)).toBe(true);
  }, 30_000);

  it('rejects animated and unsupported inputs', async () => {
    for (const name of ['animated.gif', 'animated.webp', 'animated.png']) {
      await expect(transformRaster(await fixture(name), t)).rejects.toBeInstanceOf(
        UnsupportedImageError,
      );
    }
  });
});
