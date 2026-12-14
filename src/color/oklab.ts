/**
 * sRGB <-> linear light <-> OKLab conversions.
 *
 * All channel values are floats in 0..1 unless a name says "8" (0..255 bytes).
 * The OKLab matrices are Björn Ottosson's reference values
 * (https://bottosson.github.io/posts/oklab/).
 */

export interface Lab {
  L: number;
  a: number;
  b: number;
}

export interface LinearRgb {
  r: number;
  g: number;
  b: number;
}

/** sRGB electro-optical transfer function: encoded 0..1 -> linear 0..1. */
export function srgbToLinear(v: number): number {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/** Inverse transfer function: linear 0..1 -> encoded 0..1. */
export function linearToSrgb(v: number): number {
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

const SRGB8_TO_LINEAR = new Float64Array(256);
for (let i = 0; i < 256; i++) SRGB8_TO_LINEAR[i] = srgbToLinear(i / 255);

/** Linear value of an 8-bit sRGB channel (table lookup). */
export function srgb8ToLinear(byte: number): number {
  return SRGB8_TO_LINEAR[byte] as number;
}

export function linearRgbToOklab(r: number, g: number, b: number): Lab {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

export function oklabToLinearRgb(L: number, a: number, b: number): LinearRgb {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  };
}

/** Encoded sRGB (0..1 per channel) to OKLab. */
export function srgbToOklab(r: number, g: number, b: number): Lab {
  return linearRgbToOklab(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b));
}

/** 8-bit sRGB to OKLab. */
export function srgb8ToOklab(r: number, g: number, b: number): Lab {
  return linearRgbToOklab(srgb8ToLinear(r), srgb8ToLinear(g), srgb8ToLinear(b));
}

/** OKLab chroma. */
export function chroma(lab: Lab): number {
  return Math.hypot(lab.a, lab.b);
}

/** OKLab hue in degrees, 0..360. Meaningless for neutral colors. */
export function hueDegrees(lab: Lab): number {
  const h = (Math.atan2(lab.b, lab.a) * 180) / Math.PI;
  return h < 0 ? h + 360 : h;
}

/** True when a linear RGB triple is inside the sRGB gamut, with a tolerance. */
export function inGamut(rgb: LinearRgb, eps = 1e-5): boolean {
  return (
    rgb.r >= -eps &&
    rgb.r <= 1 + eps &&
    rgb.g >= -eps &&
    rgb.g <= 1 + eps &&
    rgb.b >= -eps &&
    rgb.b <= 1 + eps
  );
}

/** WCAG relative luminance of an 8-bit sRGB color. */
export function relativeLuminance8(r: number, g: number, b: number): number {
  return 0.2126 * srgb8ToLinear(r) + 0.7152 * srgb8ToLinear(g) + 0.0722 * srgb8ToLinear(b);
}

/** WCAG contrast ratio between two relative luminances. */
export function contrastRatio(y1: number, y2: number): number {
  const hi = Math.max(y1, y2);
  const lo = Math.min(y1, y2);
  return (hi + 0.05) / (lo + 0.05);
}
