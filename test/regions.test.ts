import { describe, expect, it } from 'vitest';
import { createBaseMapping } from '../src/color/base.js';
import type { RgbaImage } from '../src/raster/pixels.js';
import { analyzeRegions } from '../src/raster/regions.js';
import { transformPixelsSelective } from '../src/raster/transform.js';

type Rgb = readonly [number, number, number];

const WHITE: Rgb = [255, 255, 255];
const INK: Rgb = [20, 20, 20];
const CHIP: Rgb = [255, 200, 40];
const base = createBaseMapping();

function canvas(width: number, height: number, color: Rgb | null = WHITE): RgbaImage {
  const data = Buffer.alloc(width * height * 4);
  if (color) {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = color[0];
      data[i + 1] = color[1];
      data[i + 2] = color[2];
      data[i + 3] = 255;
    }
  }
  return { data, width, height };
}

function rect(image: RgbaImage, x: number, y: number, w: number, h: number, color: Rgb): void {
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const p = (yy * image.width + xx) * 4;
      image.data[p] = color[0];
      image.data[p + 1] = color[1];
      image.data[p + 2] = color[2];
      image.data[p + 3] = 255;
    }
  }
}

/** A frame of the given stroke width whose outer edge is the given box. */
function frame(
  image: RgbaImage,
  x: number,
  y: number,
  w: number,
  h: number,
  stroke: number,
  color: Rgb,
): void {
  rect(image, x, y, w, stroke, color);
  rect(image, x, y + h - stroke, w, stroke, color);
  rect(image, x, y, stroke, h, color);
  rect(image, x + w - stroke, y, stroke, h, color);
}

/** Deterministic photographic texture: gradients plus noise, never light. */
function photo(image: RgbaImage, x: number, y: number, w: number, h: number): void {
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      const noise = Math.imul(xx * 374761393 + yy * 668265263, 1274126177) >>> 24;
      const p = ((y + yy) * image.width + x + xx) * 4;
      image.data[p] = 40 + Math.round((xx * 150) / w) + (noise % 40);
      image.data[p + 1] = 60 + Math.round((yy * 100) / h) + ((noise >> 2) % 30);
      image.data[p + 2] = 90 + ((noise >> 3) % 50);
      image.data[p + 3] = 255;
    }
  }
}

function pixel(image: RgbaImage, x: number, y: number): number[] {
  const p = (y * image.width + x) * 4;
  return [...image.data.subarray(p, p + 3)];
}

/** Run the selective transform on a copy; return the output and the plan. */
function run(image: RgbaImage) {
  const out: RgbaImage = { ...image, data: Buffer.from(image.data) };
  const plan = transformPixelsSelective(out, base, analyzeRegions(out, base));
  return { out, plan };
}

/** Whether a box of the output is byte-for-byte the input. */
function identical(a: RgbaImage, b: RgbaImage, x: number, y: number, w: number, h: number) {
  for (let yy = y; yy < y + h; yy++) {
    const from = (yy * a.width + x) * 4;
    const to = from + w * 4;
    if (!a.data.subarray(from, to).equals(b.data.subarray(from, to))) return false;
  }
  return true;
}

describe('kept regions: vivid light fills', () => {
  it('keeps a chip and the text on it pixel-identical; paper and outside text are mapped', () => {
    const image = canvas(200, 120);
    rect(image, 30, 30, 100, 40, CHIP);
    // "Text" on the chip and outside it.
    for (let k = 0; k < 6; k++) rect(image, 40 + k * 12, 42, 6, 14, INK);
    for (let k = 0; k < 6; k++) rect(image, 40 + k * 12, 90, 6, 14, INK);
    const { out, plan } = run(image);
    expect(identical(image, out, 30, 30, 100, 40)).toBe(true);
    expect(pixel(out, 5, 5)).toEqual([...base.bg]);
    expect(pixel(out, 42, 95)).toEqual(base.rgb8(...INK));
    expect(plan.stats.keptVivid).toBe(100 * 40);
    expect(plan.stats.pictures).toBe(0);
    // Dark text on the chip counts as kept, the text below as standalone ink.
    expect(plan.stats.keptDim).toBe(6 * 6 * 14);
    expect(plan.stats.inkStandalone).toBe(6 * 6 * 14);
  });

  it('keeps a white face enclosed by a vivid mark (hole fill)', () => {
    const image = canvas(160, 160, null);
    rect(image, 30, 30, 100, 100, [40, 120, 230]);
    rect(image, 60, 60, 40, 40, WHITE);
    const { out } = run(image);
    expect(identical(image, out, 30, 30, 100, 100)).toBe(true);
  });

  it('keeps a white label on a fill whole, straight strokes included', () => {
    // Large white lettering on a pill, on white paper. Round letters have
    // pale anti-aliased outlines; the stems of "i" and "l" are pure white,
    // the color of the paper.
    const TEAL: Rgb = [42, 138, 168];
    const image = canvas(320, 140);
    rect(image, 30, 30, 260, 80, TEAL);
    for (const x of [50, 80, 110]) {
      rect(image, x, 48, 14, 44, [225, 238, 243]);
      rect(image, x + 1, 49, 12, 42, WHITE);
    }
    for (const x of [140, 160, 180]) rect(image, x, 48, 8, 44, WHITE);
    const { out } = run(image);
    expect(identical(image, out, 30, 30, 260, 80)).toBe(true);
    expect(pixel(out, 5, 5)).toEqual([...base.bg]);
  });

  it('lets paper show through a fill whose only holes are paper', () => {
    // The counter of a colored letter, the middle of a ring: on the dark page
    // they are page, not white.
    const image = canvas(200, 160);
    rect(image, 40, 30, 120, 100, [40, 120, 230]);
    rect(image, 80, 60, 40, 40, WHITE);
    const { out } = run(image);
    expect(pixel(out, 100, 80)).toEqual([...base.bg]);
    expect(pixel(out, 50, 40)).toEqual([40, 120, 230]);
  });

  /** A small white dot with a pale anti-aliased rim: white that the fill is drawn with. */
  const dot = (image: RgbaImage, x: number, y: number) => {
    rect(image, x, y, 8, 8, [200, 220, 250]);
    rect(image, x + 1, y + 1, 6, 6, WHITE);
  };

  it('keeps the white middle of a mark that carries white content, whatever its size', () => {
    // A ring-shaped mark with white dots on it: its middle is drawn white
    // like the dots, though it is many times their size and nothing but paper
    // color.
    const image = canvas(200, 160);
    rect(image, 40, 30, 120, 100, [40, 120, 230]);
    dot(image, 48, 38);
    rect(image, 80, 60, 40, 40, WHITE);
    const { out } = run(image);
    expect(identical(image, out, 40, 30, 120, 100)).toBe(true);
    expect(pixel(out, 5, 5)).toEqual([...base.bg]);
  });

  it('lets paper show through a large hole, white content or not', () => {
    // A frame with a white dot on it: what it frames is larger than the frame.
    const image = canvas(200, 160);
    rect(image, 40, 30, 120, 100, [40, 120, 230]);
    dot(image, 44, 34);
    rect(image, 56, 46, 88, 68, WHITE);
    const { out } = run(image);
    expect(pixel(out, 100, 80)).toEqual([...base.bg]);
    expect(pixel(out, 47, 37)).toEqual([255, 255, 255]);
    expect(pixel(out, 150, 120)).toEqual([40, 120, 230]);
  });

  it('lets paper show through a hole between fills of different colors', () => {
    // Two segments of a donut chart, one with a white label: no one shape
    // owns the middle.
    const image = canvas(200, 160);
    rect(image, 40, 30, 60, 100, [40, 120, 230]);
    rect(image, 100, 30, 60, 100, [255, 140, 0]);
    dot(image, 48, 38);
    rect(image, 80, 60, 40, 40, WHITE);
    const { out } = run(image);
    expect(pixel(out, 100, 80)).toEqual([...base.bg]);
    expect(pixel(out, 51, 41)).toEqual([255, 255, 255]);
    expect(pixel(out, 50, 100)).toEqual([40, 120, 230]);
    expect(pixel(out, 150, 40)).toEqual([255, 140, 0]);
  });

  it('does not let a frame freeze what it frames, thin or thick', () => {
    for (const stroke of [2, 6]) {
      const image = canvas(300, 200);
      frame(image, 10, 10, 280, 180, stroke, [230, 40, 40]);
      rect(image, 60, 60, 80, 30, [225, 235, 250]);
      for (let k = 0; k < 8; k++) rect(image, 60 + k * 12, 120, 6, 14, INK);
      const { out, plan } = run(image);
      // The pastel panel inside the frame becomes a dark tint, the text light.
      expect(pixel(out, 100, 75)).toEqual(base.rgb8(225, 235, 250));
      expect(pixel(out, 62, 125)).toEqual(base.rgb8(...INK));
      expect(pixel(out, 200, 100)).toEqual([...base.bg]);
      // Nothing but (at most) the frame itself is kept.
      expect(plan.stats.kept).toBeLessThanOrEqual(2 * stroke * (280 + 180));
    }
  });

  it('does not keep thin vivid lines or small vivid marks', () => {
    const image = canvas(200, 100);
    rect(image, 10, 20, 180, 2, [255, 120, 0]);
    rect(image, 20, 60, 5, 5, [255, 120, 0]);
    const { plan } = run(image);
    expect(plan.stats.kept).toBe(0);
  });

  it('maps a pastel box to a dark tint', () => {
    const image = canvas(200, 120);
    rect(image, 30, 30, 120, 50, [219, 234, 254]);
    const { out, plan } = run(image);
    expect(plan.stats.kept).toBe(0);
    expect(pixel(out, 80, 50)).toEqual(base.rgb8(219, 234, 254));
  });

  it('keeps a gradient fill whole, down to its pale end', () => {
    const image = canvas(240, 120);
    // From vivid orange to a pale orange that alone would count as paper.
    for (let x = 0; x < 160; x++) {
      const t = x / 159;
      rect(image, 40 + x, 30, 1, 50, [255, Math.round(150 + 75 * t), Math.round(50 + 150 * t)]);
    }
    const { out } = run(image);
    expect(identical(image, out, 40, 30, 160, 50)).toBe(true);
  });

  // A sequential color scale: bands from near white to deep blue.
  const SCALE: Rgb[] = [
    [247, 251, 255],
    [208, 225, 242],
    [148, 196, 223],
    [107, 174, 214],
    [74, 152, 201],
    [46, 126, 188],
    [23, 100, 171],
    [8, 74, 145],
    [8, 48, 107],
  ];

  it('does not cut a color scale into a kept part and a mapped part', () => {
    const image = canvas(200, 260);
    frame(image, 79, 19, 42, 9 * 24 + 2, 1, INK);
    SCALE.forEach((color, k) => rect(image, 80, 20 + 24 * k, 40, 24, color));
    const { out, plan } = run(image);
    // The middle bands are vivid and light enough to be kept on their own;
    // with soft steps to the bands above and below they are not.
    expect(plan.stats.kept).toBe(0);
    const lightness = SCALE.map((_, k) => pixel(out, 100, 32 + 24 * k)).map(
      ([r, g, b]) => 0.2126 * (r as number) + 0.7152 * (g as number) + 0.0722 * (b as number),
    );
    for (let k = 1; k < lightness.length; k++)
      expect(lightness[k] as number).toBeGreaterThan(lightness[k - 1] as number);
  });

  it('does not keep a vivid glow that fades into the paper', () => {
    const image = canvas(200, 200);
    for (let y = 0; y < 200; y++) {
      for (let x = 0; x < 200; x++) {
        const t = Math.min(1, Math.hypot(x - 100, y - 100) / 80);
        rect(image, x, y, 1, 1, [255, Math.round(120 + 135 * t), Math.round(40 + 215 * t)]);
      }
    }
    expect(run(image).plan.stats.kept).toBe(0);
  });

  it('still keeps chips that lie against each other with a clear step', () => {
    const image = canvas(240, 120);
    rect(image, 30, 30, 60, 50, CHIP);
    rect(image, 90, 30, 60, 50, [120, 200, 255]);
    rect(image, 150, 30, 60, 50, [255, 213, 79]);
    const { out } = run(image);
    expect(identical(image, out, 34, 34, 172, 42)).toBe(true);
  });

  it('re-blends the anti-aliased edge of a chip against the mapped paper', () => {
    const image = canvas(200, 120);
    rect(image, 30, 30, 100, 40, CHIP);
    // A half-covered edge column on the right.
    const half: Rgb = [255, Math.round((200 + 255) / 2), Math.round((40 + 255) / 2)];
    rect(image, 130, 30, 1, 40, half);
    const { out } = run(image);
    const got = pixel(out, 130, 50);
    const want = CHIP.map((c, k) => (c + (base.bg[k] as number)) / 2);
    for (let k = 0; k < 3; k++)
      expect(Math.abs((got[k] as number) - (want[k] as number))).toBeLessThanOrEqual(3);
    // One pixel further out it is plain paper again.
    expect(pixel(out, 134, 50)).toEqual([...base.bg]);
  });
});

describe('kept regions: pictures', () => {
  it('keeps a photo on paper pixel-identical and reports it as clean', () => {
    const image = canvas(320, 240);
    photo(image, 40, 30, 160, 120);
    for (let k = 0; k < 10; k++) rect(image, 40 + k * 12, 170, 6, 14, INK);
    const { out, plan } = run(image);
    expect(identical(image, out, 40, 30, 160, 120)).toBe(true);
    expect(plan.stats.pictures).toBe(1);
    expect(plan.stats.uncleanPicture).toBe(0);
    expect(plan.stats.keptPicture).toBe(160 * 120);
    expect(pixel(out, 10, 10)).toEqual([...base.bg]);
    expect(pixel(out, 42, 175)).toEqual(base.rgb8(...INK));
  });

  it('keeps the light areas at the edge of a photo: no photo is transformed in part', () => {
    const image = canvas(320, 240);
    photo(image, 40, 30, 160, 120);
    // White water in a corner and along one side, open to the paper.
    rect(image, 40, 30, 50, 30, [250, 250, 250]);
    rect(image, 180, 80, 20, 40, WHITE);
    const { out, plan } = run(image);
    expect(identical(image, out, 40, 30, 160, 120)).toBe(true);
    expect(plan.stats.pictures).toBe(1);
  });

  it('keeps a light area that takes most of one side of a photo', () => {
    const image = canvas(320, 240);
    photo(image, 40, 30, 200, 160);
    // A white sky along two thirds of the right side, open to the paper.
    rect(image, 205, 55, 35, 105, WHITE);
    const { out, plan } = run(image);
    expect(identical(image, out, 40, 30, 200, 160)).toBe(true);
    expect(plan.stats.pictures).toBe(1);
  });

  it('reports a photo that runs off the image as unclean', () => {
    const image = canvas(320, 240);
    photo(image, 0, 60, 160, 120);
    const { plan } = run(image);
    expect(plan.stats.pictures).toBe(1);
    expect(plan.stats.uncleanPicture).toBe(plan.stats.keptPicture);
    expect(plan.stats.uncleanPicture).toBeGreaterThan(0);
  });

  it('reports a photo with a feathered edge as unclean', () => {
    const image = canvas(320, 240);
    photo(image, 60, 50, 160, 120);
    // Fade the outer 24 pixels of the photo into the paper.
    for (let y = 50; y < 170; y++) {
      for (let x = 60; x < 220; x++) {
        const d = Math.min(x - 60, 219 - x, y - 50, 169 - y);
        if (d >= 24) continue;
        const t = (d + 1) / 25;
        const p = (y * image.width + x) * 4;
        for (let k = 0; k < 3; k++)
          image.data[p + k] = Math.round((image.data[p + k] as number) * t + 255 * (1 - t));
      }
    }
    const { plan } = run(image);
    expect(plan.stats.pictures).toBe(1);
    expect(plan.stats.uncleanPicture).toBeGreaterThan(0);
  });

  it('does not take bold text or flat dark shapes for pictures', () => {
    const image = canvas(320, 160);
    // Heavy letter-like strokes and a flat dark block.
    for (let k = 0; k < 5; k++) {
      rect(image, 20 + k * 40, 20, 10, 60, INK);
      rect(image, 20 + k * 40, 20, 30, 10, INK);
    }
    rect(image, 220, 90, 80, 50, [36, 41, 47]);
    const { out, plan } = run(image);
    expect(plan.stats.pictures).toBe(0);
    expect(plan.stats.kept).toBe(0);
    expect(pixel(out, 24, 50)).toEqual(base.rgb8(...INK));
    expect(pixel(out, 250, 110)).toEqual(base.rgb8(36, 41, 47));
  });
});

describe('kept regions: what is not a picture', () => {
  /** A gray panel full of flat colored chips with dense "text" on them. */
  function chipPanel(): RgbaImage {
    const image = canvas(240, 200);
    rect(image, 60, 20, 120, 160, [176, 176, 176]);
    const chips: Rgb[] = [
      [226, 172, 166],
      [139, 46, 62],
      [224, 172, 212],
    ];
    for (let k = 0; k < 9; k++) {
      const y = 28 + k * 17;
      const chip = chips[k % 3] as Rgb;
      rect(image, 70, y, 100, 13, chip);
      // Glyph-like strokes with anti-aliased sides.
      for (let x = 76; x < 164; x += 4) {
        const ink: Rgb = k % 3 === 1 ? [255, 255, 255] : INK;
        const half = chip.map((c, j) => Math.round((c + (ink[j] as number)) / 2)) as [
          number,
          number,
          number,
        ];
        rect(image, x, y + 3, 1, 7, ink);
        rect(image, x + 1, y + 3, 1, 7, half);
        if (x % 8 === 0) rect(image, x, y + 3, 3, 1, ink);
      }
    }
    return image;
  }

  it('does not take a panel of flat chips and text for a picture', () => {
    const image = chipPanel();
    const { out, plan } = run(image);
    expect(plan.stats.pictures).toBe(0);
    // The panel goes through the base mapping like any flat gray.
    expect(pixel(out, 64, 100)).toEqual(base.rgb8(176, 176, 176));
  });

  it('does not take a color scale for a picture, however many tones it has', () => {
    const image = canvas(200, 300);
    frame(image, 87, 19, 26, 262, 1, INK);
    for (let y = 0; y < 260; y++) {
      const t = y / 259;
      rect(image, 88, 20 + y, 24, 1, [
        Math.round(8 + 99 * t),
        Math.round(48 + 126 * t),
        Math.round(107 + 107 * t),
      ]);
    }
    const { plan } = run(image);
    expect(plan.stats.pictures).toBe(0);
    expect(plan.stats.kept).toBe(0);
  });

  it('still takes a small busy thumbnail for a picture', () => {
    const image = canvas(160, 120);
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const noise = Math.imul(x * 374761393 + y * 668265263, 1274126177) >>> 24;
        rect(image, 60 + x, 40 + y, 1, 1, [30 + (noise % 120), 60 + ((noise >> 1) % 100), 40]);
      }
    }
    const { out, plan } = run(image);
    expect(plan.stats.pictures).toBe(1);
    expect(identical(image, out, 64, 44, 24, 24)).toBe(true);
  });

  it('takes a shallow busy strip for a picture only when it is colored', () => {
    const strip = (gray: boolean): RgbaImage => {
      const image = canvas(160, 120);
      for (let y = 0; y < 40; y++) {
        for (let x = 0; x < 13; x++) {
          const noise = Math.imul(x * 374761393 + y * 668265263, 1274126177) >>> 24;
          const v = 40 + (noise % 120);
          rect(image, 70 + x, 40 + y, 1, 1, gray ? [v, v, v] : [v, 60 + ((noise >> 1) % 100), 40]);
        }
      }
      return image;
    };
    // Too narrow for the usual depth of a picture, but busy all over.
    const colored = strip(false);
    const kept = run(colored);
    expect(kept.plan.stats.pictures).toBe(1);
    expect(identical(colored, kept.out, 72, 44, 9, 32)).toBe(true);
    // The same in gray is smeared text or a soft shadow: base mapped.
    expect(run(strip(true)).plan.stats.pictures).toBe(0);
  });
});

describe('selective transform', () => {
  it('never writes alpha and leaves fully transparent pixels alone', () => {
    const image = canvas(120, 80, null);
    rect(image, 20, 20, 60, 30, INK);
    // A soft edge: the same ink at falling alpha.
    for (let k = 0; k < 4; k++) {
      for (let y = 20; y < 50; y++) {
        const p = (y * image.width + 80 + k) * 4;
        image.data[p] = INK[0];
        image.data[p + 1] = INK[1];
        image.data[p + 2] = INK[2];
        image.data[p + 3] = 200 - k * 50;
      }
    }
    const { out } = run(image);
    for (let p = 0; p < out.data.length; p += 4) {
      expect(out.data[p + 3]).toBe(image.data[p + 3]);
    }
    // The soft edge takes the mapped ink color, so no dark fringe is left.
    expect(pixel(out, 82, 30)).toEqual(base.rgb8(...INK));
    expect(pixel(out, 40, 30)).toEqual(base.rgb8(...INK));
  });

  it('is deterministic', () => {
    const image = canvas(320, 240);
    photo(image, 40, 30, 160, 120);
    rect(image, 220, 40, 60, 30, CHIP);
    const a = run(image);
    const b = run(image);
    expect(a.out.data.equals(b.out.data)).toBe(true);
    expect(a.plan.stats).toEqual(b.plan.stats);
  });

  it('outputs exactly the input wherever the plan says keep', () => {
    const image = canvas(320, 240);
    photo(image, 40, 30, 160, 120);
    rect(image, 220, 40, 60, 30, CHIP);
    const { out, plan } = run(image);
    let kept = 0;
    for (let i = 0; i < plan.keep.length; i++) {
      if (!plan.keep[i]) continue;
      kept++;
      const p = i * 4;
      expect(out.data.readUInt32LE(p)).toBe(image.data.readUInt32LE(p));
    }
    expect(kept).toBeGreaterThanOrEqual(160 * 120 + 60 * 30 - 2000);
  });
});

describe('shadows', () => {
  /** A white box with a dark border and a soft drop shadow below and right of it. */
  function boxWithShadow(): RgbaImage {
    const image = canvas(240, 180);
    // Shadow first: a neutral gradient from 120 at the box to the paper.
    for (let y = 0; y < 180; y++) {
      for (let x = 0; x < 240; x++) {
        const dx = Math.max(40 - x, x - 170, 0);
        const dy = Math.max(40 - y, y - 120, 0);
        const d = Math.max(dx, dy);
        if (d === 0 || d > 16) continue;
        const v = Math.round(120 + (135 * d) / 17);
        rect(image, x, y, 1, 1, [v, v, v]);
      }
    }
    frame(image, 40, 40, 131, 81, 2, INK);
    rect(image, 42, 42, 127, 77, WHITE);
    return image;
  }

  it('presses a soft drop shadow on paper to the mapped paper instead of a glow', () => {
    const image = boxWithShadow();
    const { out, plan } = run(image);
    expect(plan.stats.shadow).toBeGreaterThan(1000);
    // In the shadow, at several depths: exactly the background.
    for (const d of [3, 6, 10, 14]) {
      expect(pixel(out, 100, 120 + d)).toEqual([...base.bg]);
      expect(pixel(out, 170 + d, 80)).toEqual([...base.bg]);
    }
    // The border and the inside of the box go through the base mapping.
    expect(pixel(out, 40, 80)).toEqual(base.rgb8(...INK));
    expect(pixel(out, 100, 80)).toEqual([...base.bg]);
  });

  /** A box whose shadow fades the way a blur does: fast at first, then a long faint end. */
  function boxWithBlurredShadow(noise: boolean): RgbaImage {
    const image = canvas(300, 220);
    let seed = 7;
    const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let y = 0; y < 220; y++) {
      for (let x = 0; x < 300; x++) {
        const dx = Math.max(60 - x, x - 200, 0);
        const dy = Math.max(60 - y, y - 140, 0);
        const d = Math.hypot(dx, dy);
        const shade = d === 0 ? 0 : 130 * Math.exp(-(d * d) / 128);
        const v = Math.round(255 - shade) - (noise ? Math.floor(rand() * 3) : 0);
        rect(image, x, y, 1, 1, [v, v, v]);
      }
    }
    frame(image, 60, 60, 141, 81, 2, INK);
    rect(image, 62, 62, 137, 77, WHITE);
    return image;
  }

  it.each([
    ['a clean rendering', false],
    ['noisy paper', true],
  ])('follows a blurred shadow to its faint end on %s', (_name, noise) => {
    const { out, plan } = run(boxWithBlurredShadow(noise));
    expect(plan.stats.shadow).toBeGreaterThan(3000);
    // From the dark part next to the box out to where it meets the paper:
    // the background, or what nearly white paper becomes, never a lighter ring.
    for (let d = 3; d <= 40; d++) {
      for (const [x, y] of [
        [130, 140 + d],
        [200 + d, 100],
        [130, 60 - d],
      ] as const) {
        const [r, g, b] = pixel(out, x, y) as [number, number, number];
        expect(r - base.bg[0], `${x},${y}`).toBeLessThanOrEqual(3);
        expect(g - base.bg[1], `${x},${y}`).toBeLessThanOrEqual(3);
        expect(b - base.bg[2], `${x},${y}`).toBeLessThanOrEqual(3);
      }
    }
  });

  it('leaves no faint arc where a shadow meets noisy paper', () => {
    // The values of a real export, pixel by pixel away from the box: steps of
    // four or five at first, then two, then one. On noisy paper only the
    // larger steps count as a gradient, so the soft patch ends before the
    // bare paper color: it is a shadow all the same, to its very end.
    const fade = [
      97, 107, 112, 117, 122, 127, 132, 138, 145, 152, 158, 165, 172, 179, 185, 190, 196, 201, 206,
      211, 216, 220, 225, 229, 233, 236, 239, 242, 244, 246, 248, 250, 252, 253, 254,
    ];
    const image = canvas(320, 240);
    let seed = 11;
    const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let y = 0; y < 240; y++) {
      for (let x = 0; x < 320; x++) {
        const dx = Math.max(80 - x, x - 220, 0);
        const dy = Math.max(70 - y, y - 150, 0);
        const d = Math.round(Math.hypot(dx, dy));
        // The noise of a re-saved export: a third of the pixels one step darker.
        const v =
          (d >= 1 && d <= fade.length ? (fade[d - 1] as number) : 255) - (rand() < 0.35 ? 1 : 0);
        rect(image, x, y, 1, 1, [v, v, v]);
      }
    }
    frame(image, 80, 70, 141, 81, 2, INK);
    rect(image, 82, 72, 137, 77, WHITE);
    const { out, plan } = run(image);
    expect(plan.stats.shadow).toBeGreaterThan(3000);
    for (let d = 3; d <= 45; d++) {
      for (const [x, y] of [
        [150, 150 + d],
        [220 + d, 110],
        [150, 70 - d],
        [80 - d, 110],
      ] as const) {
        const [r] = pixel(out, x, y) as [number, number, number];
        expect(r - base.bg[0], `${x},${y}`).toBeLessThanOrEqual(3);
      }
    }
  });

  it('does not take a pale panel with soft edges for a shadow', () => {
    // Nearly the paper color all over, fading out at its edge: a flat fill.
    const image = canvas(300, 200);
    for (let y = 0; y < 200; y++) {
      for (let x = 0; x < 300; x++) {
        const d = Math.max(60 - x, x - 240, 50 - y, y - 150, 0);
        if (d > 6) continue;
        const v = Math.round(240 + (15 * d) / 7);
        rect(image, x, y, 1, 1, [v, v, v]);
      }
    }
    const { out, plan } = run(image);
    expect(plan.stats.shadow).toBe(0);
    expect(pixel(out, 150, 100)).toEqual(base.rgb8(240, 240, 240));
  });

  it('can be switched off, and then the shadow glows', () => {
    const image = boxWithShadow();
    const out: RgbaImage = { ...image, data: Buffer.from(image.data) };
    const plan = transformPixelsSelective(out, base, analyzeRegions(out, base, { shadows: false }));
    expect(plan.stats.shadow).toBe(0);
    const glow = pixel(out, 100, 124);
    expect(glow[0]).toBeGreaterThan(base.bg[0] + 40);
  });

  it('leaves flat gray fills, grid lines and bordered gradient fills to the base mapping', () => {
    const image = canvas(320, 200);
    // A flat pale panel without a border, and grid lines.
    rect(image, 20, 20, 120, 60, [240, 240, 240]);
    for (let k = 0; k < 5; k++) rect(image, 20, 100 + k * 16, 120, 1, [225, 225, 225]);
    // A gradient-filled button inside a dark border.
    for (let y = 0; y < 60; y++) {
      const v = Math.round(245 - y);
      rect(image, 180, 30 + y, 100, 1, [v, v, v]);
    }
    frame(image, 178, 28, 104, 64, 2, INK);
    const { out, plan } = run(image);
    expect(plan.stats.shadow).toBe(0);
    expect(pixel(out, 80, 50)).toEqual(base.rgb8(240, 240, 240));
    expect(pixel(out, 80, 100)).toEqual(base.rgb8(225, 225, 225));
    expect(pixel(out, 230, 60)).toEqual(base.rgb8(215, 215, 215));
  });

  it('keeps a translucent dark shadow on the canvas dark', () => {
    const image = canvas(200, 140, null);
    // The shadow of a box: black, alpha falling off slowly.
    for (let y = 0; y < 140; y++) {
      for (let x = 0; x < 200; x++) {
        const dx = Math.max(40 - x, x - 139, 0);
        const dy = Math.max(30 - y, y - 89, 0);
        const d = Math.max(dx, dy);
        if (d === 0 || d > 20) continue;
        const p = (y * image.width + x) * 4;
        image.data[p + 3] = Math.round(120 - d * 6);
      }
    }
    rect(image, 40, 30, 100, 60, CHIP);
    const { out, plan } = run(image);
    expect(plan.stats.shadow).toBeGreaterThan(2000);
    // Every pixel that shows (alpha > 0) is unchanged: the box and its shadow.
    let shown = 0;
    for (let p = 0; p < out.data.length; p += 4) {
      if (image.data[p + 3] === 0) continue;
      shown++;
      expect(out.data.readUInt32LE(p)).toBe(image.data.readUInt32LE(p));
    }
    expect(shown).toBeGreaterThan(100 * 60 + 2000);
  });

  it('still maps the translucent edge of dark text on the canvas', () => {
    const image = canvas(120, 80, null);
    rect(image, 20, 20, 60, 30, INK);
    // One-pixel anti-aliased edge: alpha drops within a pixel.
    for (let y = 20; y < 50; y++) {
      const p = (y * image.width + 80) * 4;
      image.data[p] = INK[0];
      image.data[p + 1] = INK[1];
      image.data[p + 2] = INK[2];
      image.data[p + 3] = 110;
    }
    const { out, plan } = run(image);
    expect(plan.stats.shadow).toBe(0);
    expect(pixel(out, 80, 30)).toEqual(base.rgb8(...INK));
  });
});

describe('pale texture: light content that could be a missed picture', () => {
  /** A light patch that is nearly flat but wobbles by one or two levels, like a photo backdrop. */
  function backdrop(image: RgbaImage, x: number, y: number, w: number, h: number, level: number) {
    for (let yy = 0; yy < h; yy++) {
      for (let xx = 0; xx < w; xx++) {
        const noise = Math.imul(xx * 374761393 + yy * 668265263, 1274126177) >>> 24;
        const v = level + (noise % 3) - 1 + Math.round((xx + yy) / 24);
        rect(image, x + xx, y + yy, 1, 1, [v, v, v + 3]);
      }
    }
  }
  const pale = (image: RgbaImage) => analyzeRegions(image, base).stats.paleTexture;

  it('finds pale photo patches that end at an edge', () => {
    const image = canvas(200, 120);
    backdrop(image, 20, 20, 60, 60, 218);
    backdrop(image, 100, 20, 60, 60, 232);
    expect(pale(image)).toBeGreaterThan(2 * 50 * 50);
  });

  it('does not count flat paper, flat pastel panels or dither on the paper', () => {
    const image = canvas(200, 120);
    rect(image, 20, 20, 60, 60, [219, 234, 254]);
    frame(image, 100, 20, 60, 60, 2, INK);
    for (let y = 0; y < 120; y++)
      for (let x = 0; x < 200; x++)
        if (Math.imul(x * 7919 + y * 104729, 2654435761) >>> 28 === 0 && x > 170)
          rect(image, x, y, 1, 1, [254, 255, 254]);
    expect(pale(image)).toBe(0);
  });

  it('does not count a glow that melts into the paper', () => {
    const image = canvas(200, 120);
    rect(image, 60, 40, 80, 40, INK);
    for (let y = 0; y < 120; y++) {
      for (let x = 0; x < 200; x++) {
        const d = Math.max(60 - x, x - 139, 40 - y, y - 79, 0);
        if (d === 0 || d > 24) continue;
        const v = 255 - Math.round((24 - d) * 1.5) + ((x * 3 + y * 5) % 2);
        rect(image, x, y, 1, 1, [v, v, v]);
      }
    }
    expect(pale(image)).toBe(0);
  });

  it('does not count a gradient that runs along one axis', () => {
    const image = canvas(200, 120);
    for (let y = 0; y < 60; y++) rect(image, 20, 20 + y, 160, 1, [250 - y, 250 - y, 252 - y]);
    expect(pale(image)).toBe(0);
  });

  it('does not count the anti-aliasing around text and lines', () => {
    const image = canvas(200, 120);
    for (let y = 20; y < 100; y += 6) {
      rect(image, 20, y, 160, 1, [200, 200, 200]);
      rect(image, 20, y + 1, 160, 1, INK);
      rect(image, 20, y + 2, 160, 1, [228, 228, 228]);
    }
    expect(pale(image)).toBe(0);
  });

  it('leaves a kept photo out', () => {
    const image = canvas(200, 120);
    photo(image, 40, 20, 120, 80);
    expect(pale(image)).toBe(0);
  });
});
