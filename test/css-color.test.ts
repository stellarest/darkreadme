import { describe, expect, it } from 'vitest';
import {
  formatCssColor,
  parseCssColor,
  parseOpaqueColor,
  replaceColorsInValue,
} from '../src/color/css.js';

const rgb = (s: string) => {
  const c = parseCssColor(s);
  return c ? [Math.round(c.r), Math.round(c.g), Math.round(c.b), c.alphaText] : null;
};

describe('parseCssColor', () => {
  it('parses hex with 3, 4, 6 and 8 digits', () => {
    expect(rgb('#fff')).toEqual([255, 255, 255, null]);
    expect(rgb('#1a2B3c')).toEqual([26, 43, 60, null]);
    expect(rgb('#f008')).toEqual([255, 0, 0, '88']);
    expect(rgb('#11223380')).toEqual([17, 34, 51, '80']);
    expect(rgb('#12')).toBeNull();
    expect(rgb('#ggg')).toBeNull();
  });

  it('parses named colors in any case', () => {
    expect(rgb('red')).toEqual([255, 0, 0, null]);
    expect(rgb('RebeccaPurple')).toEqual([102, 51, 153, null]);
    expect(rgb('LightGoldenRodYellow')).toEqual([250, 250, 210, null]);
  });

  it('parses rgb() and rgba() in legacy and modern syntax', () => {
    expect(rgb('rgb(1, 2, 3)')).toEqual([1, 2, 3, null]);
    expect(rgb('rgb(1 2 3)')).toEqual([1, 2, 3, null]);
    expect(rgb('rgb(100%, 0%, 50%)')).toEqual([255, 0, 128, null]);
    expect(rgb('rgba(10,20,30,.5)')).toEqual([10, 20, 30, '.5']);
    expect(rgb('rgb(10 20 30 / 50%)')).toEqual([10, 20, 30, '50%']);
    expect(rgb('rgb(300, -5, 0)')).toEqual([255, 0, 0, null]);
  });

  it('parses hsl() and hsla()', () => {
    expect(rgb('hsl(0, 100%, 50%)')).toEqual([255, 0, 0, null]);
    expect(rgb('hsl(120deg 100% 25%)')).toEqual([0, 128, 0, null]);
    expect(rgb('hsla(240, 100%, 50%, 0.3)')).toEqual([0, 0, 255, '0.3']);
    expect(rgb('hsl(0, 0%, 100%)')).toEqual([255, 255, 255, null]);
    expect(rgb('hsl(0.5turn 100% 50%)')).toEqual([0, 255, 255, null]);
  });

  it('rejects everything that is not a plain color', () => {
    for (const v of [
      'none',
      'currentColor',
      'transparent',
      'inherit',
      'url(#a)',
      'var(--x)',
      '',
      'Canvas',
    ]) {
      expect(parseCssColor(v)).toBeNull();
    }
  });
});

describe('formatCssColor', () => {
  it('writes opaque colors as #rrggbb and keeps alpha verbatim', () => {
    expect(formatCssColor([1, 2, 3], parseCssColor('red')!)).toBe('#010203');
    expect(formatCssColor([1, 2, 3], parseCssColor('#f008')!)).toBe('#01020388');
    expect(formatCssColor([1, 2, 3], parseCssColor('rgba(0,0,0,.25)')!)).toBe('rgba(1, 2, 3, .25)');
    expect(formatCssColor([1, 2, 3], parseCssColor('hsl(0 0% 0% / 40%)')!)).toBe(
      'rgba(1, 2, 3, 40%)',
    );
  });
});

describe('parseOpaqueColor', () => {
  it('accepts opaque colors only', () => {
    expect(parseOpaqueColor('#0d1117')).toEqual([13, 17, 23]);
    expect(parseOpaqueColor('black')).toEqual([0, 0, 0]);
    expect(parseOpaqueColor('#0008')).toBeNull();
    expect(parseOpaqueColor('nope')).toBeNull();
  });
});

describe('replaceColorsInValue', () => {
  const invert = (c: { r: number; g: number; b: number }) =>
    [255 - c.r, 255 - c.g, 255 - c.b] as const;

  it('rewrites only color tokens', () => {
    expect(replaceColorsInValue('#fff', invert)).toBe('#000000');
    expect(replaceColorsInValue('url(#red) black', invert)).toBe('url(#red) #ffffff');
    expect(replaceColorsInValue('1px solid rgb(0, 0, 0)', invert)).toBe('1px solid #ffffff');
    expect(replaceColorsInValue('none', invert)).toBe('none');
    expect(replaceColorsInValue('currentColor', invert)).toBe('currentColor');
    expect(replaceColorsInValue('var(--red, red)', invert)).toBe('var(--red, red)');
    expect(replaceColorsInValue('url(data:image/png;base64,white)', invert)).toBe(
      'url(data:image/png;base64,white)',
    );
  });

  it('does not treat longer identifiers containing color names as colors', () => {
    expect(replaceColorsInValue('redish bluesky', invert)).toBe('redish bluesky');
    expect(replaceColorsInValue('#abcdefg', invert)).toBe('#abcdefg');
  });
});
