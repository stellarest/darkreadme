/**
 * Parsing and formatting of CSS color values as they appear in SVG markup:
 * hex (3/4/6/8 digits), named colors, rgb()/rgba(), hsl()/hsla().
 */

export interface ParsedColor {
  /** 8-bit sRGB channels (may be fractional for hsl()/percent inputs). */
  r: number;
  g: number;
  b: number;
  /** Alpha exactly as written in the source, or null when the color is opaque. */
  alphaText: string | null;
  /** Notation the color was written in; the rewritten color keeps its family. */
  notation: 'hex' | 'named' | 'rgb' | 'hsl';
}

// prettier-ignore
const NAMED: Record<string, number> = {
  aliceblue: 0xf0f8ff, antiquewhite: 0xfaebd7, aqua: 0x00ffff, aquamarine: 0x7fffd4, azure: 0xf0ffff,
  beige: 0xf5f5dc, bisque: 0xffe4c4, black: 0x000000, blanchedalmond: 0xffebcd, blue: 0x0000ff,
  blueviolet: 0x8a2be2, brown: 0xa52a2a, burlywood: 0xdeb887, cadetblue: 0x5f9ea0, chartreuse: 0x7fff00,
  chocolate: 0xd2691e, coral: 0xff7f50, cornflowerblue: 0x6495ed, cornsilk: 0xfff8dc, crimson: 0xdc143c,
  cyan: 0x00ffff, darkblue: 0x00008b, darkcyan: 0x008b8b, darkgoldenrod: 0xb8860b, darkgray: 0xa9a9a9,
  darkgreen: 0x006400, darkgrey: 0xa9a9a9, darkkhaki: 0xbdb76b, darkmagenta: 0x8b008b,
  darkolivegreen: 0x556b2f, darkorange: 0xff8c00, darkorchid: 0x9932cc, darkred: 0x8b0000,
  darksalmon: 0xe9967a, darkseagreen: 0x8fbc8f, darkslateblue: 0x483d8b, darkslategray: 0x2f4f4f,
  darkslategrey: 0x2f4f4f, darkturquoise: 0x00ced1, darkviolet: 0x9400d3, deeppink: 0xff1493,
  deepskyblue: 0x00bfff, dimgray: 0x696969, dimgrey: 0x696969, dodgerblue: 0x1e90ff, firebrick: 0xb22222,
  floralwhite: 0xfffaf0, forestgreen: 0x228b22, fuchsia: 0xff00ff, gainsboro: 0xdcdcdc, ghostwhite: 0xf8f8ff,
  gold: 0xffd700, goldenrod: 0xdaa520, gray: 0x808080, green: 0x008000, greenyellow: 0xadff2f,
  grey: 0x808080, honeydew: 0xf0fff0, hotpink: 0xff69b4, indianred: 0xcd5c5c, indigo: 0x4b0082,
  ivory: 0xfffff0, khaki: 0xf0e68c, lavender: 0xe6e6fa, lavenderblush: 0xfff0f5, lawngreen: 0x7cfc00,
  lemonchiffon: 0xfffacd, lightblue: 0xadd8e6, lightcoral: 0xf08080, lightcyan: 0xe0ffff,
  lightgoldenrodyellow: 0xfafad2, lightgray: 0xd3d3d3, lightgreen: 0x90ee90, lightgrey: 0xd3d3d3,
  lightpink: 0xffb6c1, lightsalmon: 0xffa07a, lightseagreen: 0x20b2aa, lightskyblue: 0x87cefa,
  lightslategray: 0x778899, lightslategrey: 0x778899, lightsteelblue: 0xb0c4de, lightyellow: 0xffffe0,
  lime: 0x00ff00, limegreen: 0x32cd32, linen: 0xfaf0e6, magenta: 0xff00ff, maroon: 0x800000,
  mediumaquamarine: 0x66cdaa, mediumblue: 0x0000cd, mediumorchid: 0xba55d3, mediumpurple: 0x9370db,
  mediumseagreen: 0x3cb371, mediumslateblue: 0x7b68ee, mediumspringgreen: 0x00fa9a,
  mediumturquoise: 0x48d1cc, mediumvioletred: 0xc71585, midnightblue: 0x191970, mintcream: 0xf5fffa,
  mistyrose: 0xffe4e1, moccasin: 0xffe4b5, navajowhite: 0xffdead, navy: 0x000080, oldlace: 0xfdf5e6,
  olive: 0x808000, olivedrab: 0x6b8e23, orange: 0xffa500, orangered: 0xff4500, orchid: 0xda70d6,
  palegoldenrod: 0xeee8aa, palegreen: 0x98fb98, paleturquoise: 0xafeeee, palevioletred: 0xdb7093,
  papayawhip: 0xffefd5, peachpuff: 0xffdab9, peru: 0xcd853f, pink: 0xffc0cb, plum: 0xdda0dd,
  powderblue: 0xb0e0e6, purple: 0x800080, rebeccapurple: 0x663399, red: 0xff0000, rosybrown: 0xbc8f8f,
  royalblue: 0x4169e1, saddlebrown: 0x8b4513, salmon: 0xfa8072, sandybrown: 0xf4a460, seagreen: 0x2e8b57,
  seashell: 0xfff5ee, sienna: 0xa0522d, silver: 0xc0c0c0, skyblue: 0x87ceeb, slateblue: 0x6a5acd,
  slategray: 0x708090, slategrey: 0x708090, snow: 0xfffafa, springgreen: 0x00ff7f, steelblue: 0x4682b4,
  tan: 0xd2b48c, teal: 0x008080, thistle: 0xd8bfd8, tomato: 0xff6347, turquoise: 0x40e0d0,
  violet: 0xee82ee, wheat: 0xf5deb3, white: 0xffffff, whitesmoke: 0xf5f5f5, yellow: 0xffff00,
  yellowgreen: 0x9acd32,
};

/** True when `name` (any case) is a CSS named color. */
export function isNamedColor(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(NAMED, name.toLowerCase());
}

function parseHex(text: string): ParsedColor | null {
  const h = text.slice(1);
  if (!/^[0-9a-fA-F]+$/.test(h)) return null;
  const pair = (i: number) => parseInt(h.slice(i, i + 2), 16);
  const single = (i: number) => parseInt(h.charAt(i) + h.charAt(i), 16);
  if (h.length === 3)
    return { r: single(0), g: single(1), b: single(2), alphaText: null, notation: 'hex' };
  if (h.length === 4)
    return {
      r: single(0),
      g: single(1),
      b: single(2),
      alphaText: h.charAt(3) + h.charAt(3),
      notation: 'hex',
    };
  if (h.length === 6)
    return { r: pair(0), g: pair(2), b: pair(4), alphaText: null, notation: 'hex' };
  if (h.length === 8)
    return { r: pair(0), g: pair(2), b: pair(4), alphaText: h.slice(6, 8), notation: 'hex' };
  return null;
}

const NUM = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?`;
const FUNC_RE = new RegExp(
  String.raw`^(rgba?|hsla?)\(\s*(${NUM})(%|deg|turn|rad|grad)?\s*[,\s]\s*(${NUM})(%)?\s*[,\s]\s*(${NUM})(%)?\s*(?:[,/]\s*(${NUM}%?)\s*)?\)$`,
  'i',
);

function clampByte(v: number): number {
  return Math.min(255, Math.max(0, v));
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = (((h % 360) + 360) % 360) / 360;
  const sat = Math.min(1, Math.max(0, s));
  const lig = Math.min(1, Math.max(0, l));
  if (sat === 0) return [lig * 255, lig * 255, lig * 255];
  const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
  const p = 2 * lig - q;
  const channel = (t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [channel(hue + 1 / 3) * 255, channel(hue) * 255, channel(hue - 1 / 3) * 255];
}

function parseFunction(text: string): ParsedColor | null {
  const m = FUNC_RE.exec(text);
  if (!m) return null;
  const fn = (m[1] as string).toLowerCase();
  const a = Number(m[2]);
  const b = Number(m[4]);
  const c = Number(m[6]);
  const alphaText = m[8] ?? null;
  if (fn.startsWith('rgb')) {
    if (m[3] && m[3] !== '%') return null;
    const percents = [m[3], m[5], m[7]].filter((u) => u === '%').length;
    if (percents !== 0 && percents !== 3) return null;
    const toByte = (v: number) => clampByte(percents === 3 ? (v * 255) / 100 : v);
    return {
      r: toByte(a),
      g: toByte(b),
      b: toByte(c),
      alphaText,
      notation: 'rgb',
    };
  }
  if (m[3] === '%' || m[5] !== '%' || m[7] !== '%') return null;
  const unit = (m[3] ?? 'deg').toLowerCase();
  const degrees =
    unit === 'turn'
      ? a * 360
      : unit === 'rad'
        ? (a * 180) / Math.PI
        : unit === 'grad'
          ? a * 0.9
          : a;
  const [r, g, bl] = hslToRgb(degrees, b / 100, c / 100);
  return { r, g, b: bl, alphaText, notation: 'hsl' };
}

/**
 * Parse one CSS color token. Returns null for anything that is not a plain
 * color (`none`, `currentColor`, `transparent`, `inherit`, `url(#x)`, system
 * colors, `var(...)`, ...), which callers must leave untouched.
 */
export function parseCssColor(input: string): ParsedColor | null {
  const text = input.trim();
  if (text === '') return null;
  if (text.startsWith('#')) return parseHex(text);
  const lower = text.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(NAMED, lower)) {
    const v = NAMED[lower] as number;
    return {
      r: (v >> 16) & 255,
      g: (v >> 8) & 255,
      b: v & 255,
      alphaText: null,
      notation: 'named',
    };
  }
  if (/^(rgb|hsl)a?\(/i.test(text)) return parseFunction(text);
  return null;
}

function hex2(v: number): string {
  return Math.round(clampByte(v)).toString(16).padStart(2, '0');
}

/**
 * Format a rewritten color. Opaque colors become `#rrggbb`. Colors that had an
 * alpha keep it verbatim: hex inputs stay hex (`#rrggbbaa`), functional inputs
 * become `rgba(r, g, b, <alpha as written>)`.
 */
export function formatCssColor(
  rgb: readonly [number, number, number],
  source: ParsedColor,
): string {
  const [r, g, b] = rgb;
  if (source.alphaText === null) return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  if (source.notation === 'hex') return `#${hex2(r)}${hex2(g)}${hex2(b)}${source.alphaText}`;
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${source.alphaText})`;
}

/**
 * Parse a color given on the command line (`--bg`, `--fg`). Must be opaque.
 */
export function parseOpaqueColor(input: string): [number, number, number] | null {
  const c = parseCssColor(input);
  if (!c || c.alphaText !== null) return null;
  return [Math.round(c.r), Math.round(c.g), Math.round(c.b)];
}

const TOKEN_RE = new RegExp(
  String.raw`url\([^)]*\)|var\([^)]*\)|#[0-9a-fA-F]{3,8}(?![0-9a-zA-Z_-])|(?:rgb|hsl)a?\([^)]*\)|[a-zA-Z][a-zA-Z0-9-]*`,
  'g',
);

/**
 * Rewrite every color token inside a CSS value (`#fff`, `url(#g) red`,
 * `1px solid rgb(0,0,0)`), leaving all other text byte-for-byte intact. A
 * token for which `map` returns null stays exactly as it is written.
 */
export function replaceColorsInValue(
  value: string,
  map: (color: ParsedColor) => readonly [number, number, number] | null,
): string {
  return value.replace(TOKEN_RE, (token) => {
    const first = token.charAt(0);
    if (first !== '#' && !/^(rgb|hsl)a?\(/i.test(token) && !isNamedColor(token)) return token;
    const parsed = parseCssColor(token);
    if (!parsed) return token;
    const mapped = map(parsed);
    return mapped ? formatCssColor(mapped, parsed) : token;
  });
}
