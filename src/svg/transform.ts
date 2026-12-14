/**
 * SVG transform: rewrite colors in the markup, touching nothing else.
 *
 * Every place where the markup states a color is a *slot*: one color token in
 * an attribute, a `style` or a stylesheet rule, or one of the blacks that SVG
 * implies (the default fill, `currentColor`, a `<stop>` or flood without a
 * color). `rewriteSvg` asks its caller for the new color of every slot, so
 * the same walk serves the uniform color function (`transformSvg`), the
 * marker rendering that finds out which pixels a slot paints, and the
 * selective rewrite that follows from it (`selective.ts`).
 */

import { type ParsedColor, replaceColorsInValue } from '../color/css.js';
import type { DarkTransform } from '../color/transform.js';
import { rewriteCss } from './css.js';
import { type SvgToken, SvgParseError, tokenizeSvg } from './tokenize.js';

/** Presentation attributes that hold a paint or a color (SPEC 4.3). */
const COLOR_ATTRIBUTES = new Set([
  'fill',
  'stroke',
  'stop-color',
  'flood-color',
  'lighting-color',
  'color',
]);

/**
 * CSS properties whose colors are rewritten. The first six are the SVG ones;
 * the rest only matter for HTML inside <foreignObject> and are rewritten on a
 * best-effort basis when a conversion is forced.
 */
const CSS_COLOR_PROPERTIES = new Set([
  ...COLOR_ATTRIBUTES,
  'background',
  'background-color',
  'border',
  'border-color',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-top-color',
  'border-right-color',
  'border-bottom-color',
  'border-left-color',
  'outline',
  'outline-color',
  'text-decoration-color',
]);

/** Filter primitives that move, blur or combine pixels without recoloring them. */
const SAFE_FILTER_PRIMITIVES = new Set([
  'feblend',
  'fecomposite',
  'fecomponenttransfer',
  'feconvolvematrix',
  'fedisplacementmap',
  'fedropshadow',
  'feflood',
  'fefunca',
  'fegaussianblur',
  'femerge',
  'femergenode',
  'femorphology',
  'feoffset',
  'fetile',
]);

/** Why an SVG cannot be converted safely by rewriting its markup. */
export type SvgUnsafeReason =
  | 'embedded-image'
  | 'foreign-object'
  | 'color-filter'
  | 'blend-mode'
  | 'external-stylesheet'
  | 'mask-with-stylesheet'
  | 'mask-inherits-color'
  | 'entity-in-color';

export interface SvgTransformResult {
  /** The rewritten SVG. Best effort when `unsafe` is not empty. */
  svg: string;
  /** The SVG already adapts to the theme (`prefers-color-scheme` in its CSS). */
  themed: boolean;
  /** Constructs whose colors cannot be rewritten safely; empty means safe. */
  unsafe: SvgUnsafeReason[];
}

/** One place where the markup states (or implies) a color. */
export interface SvgSlot {
  /** The color as written, 8-bit sRGB. */
  rgb: readonly [number, number, number];
  /** The color has an alpha of its own (`#rrggbbaa`, `rgba()`). */
  translucent: boolean;
  /** A gradient stop: it paints blends, never its own color alone. */
  gradient: boolean;
  /**
   * The property the color is stated for (`fill`, `stroke`, `stop-color`,
   * ...), lower-cased; null where there is no single one (an animation).
   */
  property: string | null;
  /** The rewrite puts the slot's color into the output. */
  used: boolean;
}

export interface SvgRewriteResult extends SvgTransformResult {
  /** Every color slot, in document order; implied blacks come last. */
  slots: SvgSlot[];
  /** A SMIL animation changes a color over time. */
  animatesColor: boolean;
}

/** The new color of a slot, or null to leave it exactly as it is written. */
export type SvgSlotMapper = (
  rgb: readonly [number, number, number],
  slot: number,
) => readonly [number, number, number] | null;

export interface SvgRewriteOptions {
  /** Attributes to add to the root element when it does not have them. */
  rootAttributes?: Record<string, string>;
  /**
   * Declarations to add to the inline style of an element that draws (see
   * `DRAWING_ELEMENTS`), or null for none. Elements are numbered in document
   * order, like slots. An inline declaration wins over every style rule and
   * every inherited value, so this pins the paint of one element whatever
   * rule it shares with others. Elements inside a mask are never asked for.
   */
  pin?: (element: number) => string | null;
}

/** Elements that draw with a fill and a stroke of their own. */
const DRAWING_ELEMENTS = new Set([
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'textpath',
]);

interface Edit {
  start: number;
  end: number;
  text: string;
}

function hex(rgb: readonly [number, number, number]): string {
  return '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
}

function attr(token: Extract<SvgToken, { type: 'open' }>, name: string) {
  return token.attrs.find((a) => a.name.toLowerCase() === name);
}

/** Does a `style` attribute declare `property`? */
function styleDeclares(style: string | undefined, property: string): boolean {
  if (!style) return false;
  let found = false;
  rewriteCss(style, true, (p) => {
    if (p === property) found = true;
    return null;
  });
  return found;
}

/**
 * Rewrite an SVG document. Never throws for well-formed input; throws
 * SvgParseError when the markup cannot be tokenized.
 */
export function transformSvg(source: string, transform: DarkTransform): SvgTransformResult {
  const { svg, themed, unsafe } = rewriteSvg(source, (rgb) =>
    transform.rgb8(rgb[0], rgb[1], rgb[2]),
  );
  return { svg, themed, unsafe };
}

/**
 * Rewrite an SVG document, asking `map` for the color of every slot. The
 * numbering of the slots depends on the document only, so two rewrites of the
 * same document agree on it.
 */
export function rewriteSvg(
  source: string,
  map: SvgSlotMapper,
  options: SvgRewriteOptions = {},
): SvgRewriteResult {
  const tokens = tokenizeSvg(source);
  const edits: Edit[] = [];
  const unsafe = new Set<SvgUnsafeReason>();
  let themed = false;
  let usesCurrentColor = false;
  let hasMask = false;
  let stylesheetHasColors = false;
  let stylesheetSetsStopColor = false;
  let stylesheetSetsFloodColor = false;

  const slots: SvgSlot[] = [];
  let animatesColor = false;
  // What the slots allocated by the current `mapValue` call are.
  let slotProperty: string | null = null;
  const mapColor = (c: ParsedColor) => {
    const rgb = [Math.round(c.r), Math.round(c.g), Math.round(c.b)] as const;
    slots.push({
      rgb,
      translucent: c.alphaText !== null,
      gradient: slotProperty === 'stop-color',
      property: slotProperty,
      used: true,
    });
    return map(rgb, slots.length - 1);
  };
  const mapValue = (value: string, property: string | null) => {
    slotProperty = property;
    return replaceColorsInValue(value, mapColor);
  };
  /** The slots allocated since `from` are not written to the output. */
  const discardSlots = (from: number) => {
    for (let k = from; k < slots.length; k++) (slots[k] as SvgSlot).used = false;
  };
  /** A black that the markup implies; each gets a slot of its own. */
  const impliedBlack = (property: string): string | null => {
    slots.push({
      rgb: [0, 0, 0],
      translucent: false,
      gradient: property === 'stop-color',
      property,
      used: true,
    });
    const mapped = map([0, 0, 0], slots.length - 1);
    return mapped ? hex(mapped) : null;
  };
  /** ` name="color"` for an implied black, or nothing when it stays implied. */
  const impliedAttribute = (name: string): string => {
    const color = impliedBlack(name);
    return color === null ? '' : ` ${name}="${color}"`;
  };

  const noteValue = (value: string) => {
    if (/currentcolor/i.test(value)) usesCurrentColor = true;
  };

  const rewriteDeclarations = (css: string, inBlock: boolean, convert: boolean, sheet: boolean) => {
    const scan = rewriteCss(css, inBlock, (property, value) => {
      if (property === 'mix-blend-mode' && !/^normal$/i.test(value.trim()))
        unsafe.add('blend-mode');
      if (property === 'filter' && /[a-z-]+\(/i.test(value.replace(/url\([^)]*\)/gi, '')))
        unsafe.add('color-filter');
      const isCustom = property.startsWith('--');
      if (!CSS_COLOR_PROPERTIES.has(property) && !isCustom) return null;
      noteValue(value);
      const firstSlot = slots.length;
      const replaced = mapValue(value, property);
      const hasColors = slots.length > firstSlot;
      if (isCustom) {
        // Custom properties are rewritten only when the whole value is one color.
        if (!hasColors || /\s/.test(value.trim())) {
          discardSlots(firstSlot);
          return null;
        }
      }
      if (sheet && hasColors) stylesheetHasColors = true;
      if (sheet && property === 'stop-color') stylesheetSetsStopColor = true;
      if (sheet && property === 'flood-color') stylesheetSetsFloodColor = true;
      if (!convert) discardSlots(firstSlot);
      return convert ? replaced : null;
    });
    for (const rule of scan.atRules) {
      if (rule.startsWith('@import')) unsafe.add('external-stylesheet');
      if (rule.startsWith('@media') && rule.includes('prefers-color-scheme')) themed = true;
    }
    return scan.css;
  };

  // Element context while walking the token stream.
  interface Frame {
    name: string;
    /** The element, or an ancestor, sets fill/color itself (attribute or style). */
    setsPaint: boolean;
  }
  const stack: Frame[] = [];
  let maskDepth = 0; // > 0 while inside <mask>
  let styleDepth = 0; // > 0 while inside <style>
  let root: Extract<SvgToken, { type: 'open' }> | null = null;
  let element = -1;
  const pendingStops: Extract<SvgToken, { type: 'open' }>[] = [];
  const pendingFloods: Extract<SvgToken, { type: 'open' }>[] = [];
  const pendingMasks: { token: Extract<SvgToken, { type: 'open' }>; inherits: boolean }[] = [];

  for (const token of tokens) {
    if (token.type === 'pi') {
      if (/^<\?xml-stylesheet/i.test(source.slice(token.start, token.end)))
        unsafe.add('external-stylesheet');
      continue;
    }
    if (token.type === 'text' || token.type === 'cdata') {
      if (styleDepth > 0) {
        const start = token.type === 'cdata' ? token.contentStart : token.start;
        const end = token.type === 'cdata' ? token.contentEnd : token.end;
        const css = source.slice(start, end);
        const rewritten = rewriteDeclarations(css, false, true, true);
        if (rewritten !== css) edits.push({ start, end, text: rewritten });
      }
      continue;
    }
    if (token.type === 'close') {
      const lower = token.name.toLowerCase();
      // Tolerate stray closing tags; pop to the matching frame if there is one.
      const index = stack.map((f) => f.name).lastIndexOf(lower);
      if (index !== -1) {
        for (let k = stack.length - 1; k >= index; k--) {
          const frame = stack.pop() as Frame;
          if (frame.name === 'mask') maskDepth--;
          if (frame.name === 'style') styleDepth--;
        }
      }
      continue;
    }
    if (token.type !== 'open') continue;

    const lower = token.name.toLowerCase();
    const styleAttr = attr(token, 'style');
    if (root === null && lower === 'svg') root = token;
    element++;

    // Unsafe constructs.
    if (lower === 'image' || lower === 'feimage') unsafe.add('embedded-image');
    if (lower === 'foreignobject') unsafe.add('foreign-object');
    if (lower === 'link') unsafe.add('external-stylesheet');
    if (lower.startsWith('fe') && lower.length > 2 && !SAFE_FILTER_PRIMITIVES.has(lower))
      unsafe.add('color-filter');
    if (lower === 'feblend' && !/^(normal)?$/i.test(attr(token, 'mode')?.value.trim() ?? ''))
      unsafe.add('blend-mode');
    if (lower === 'fecomposite' && /arithmetic/i.test(attr(token, 'operator')?.value ?? ''))
      unsafe.add('color-filter');

    const parentSetsPaint = stack.length > 0 && (stack[stack.length - 1] as Frame).setsPaint;
    const setsPaintHere =
      token !== root &&
      (attr(token, 'fill') !== undefined ||
        attr(token, 'color') !== undefined ||
        styleDeclares(styleAttr?.value, 'fill') ||
        styleDeclares(styleAttr?.value, 'color'));

    const insideMask = maskDepth > 0 || lower === 'mask';
    if (lower === 'mask') {
      hasMask = true;
      // A mask is a luminance image: its colors must not change. Remember it
      // so its default paint can be pinned to black once the root gets a fill.
      pendingMasks.push({ token, inherits: parentSetsPaint });
    }

    const pinned =
      options.pin && !insideMask && DRAWING_ELEMENTS.has(lower) ? options.pin(element) : null;
    for (const a of token.attrs) {
      const name = a.name.toLowerCase();
      if (COLOR_ATTRIBUTES.has(name)) {
        noteValue(a.value);
        if (a.value.includes('&')) unsafe.add('entity-in-color');
        else if (!insideMask) {
          const replaced = mapValue(a.value, name);
          if (replaced !== a.value)
            edits.push({ start: a.valueStart, end: a.valueEnd, text: replaced });
        }
      } else if (name === 'style') {
        let rewritten = rewriteDeclarations(a.value, true, !insideMask, false);
        if (pinned) {
          // Later declarations win: the pin goes last.
          const body = rewritten.trimEnd();
          rewritten = body + (body === '' || body.endsWith(';') ? '' : ';') + pinned;
        }
        if (rewritten !== a.value)
          edits.push({ start: a.valueStart, end: a.valueEnd, text: rewritten });
      }
    }
    if (pinned && !styleAttr) {
      edits.push({ start: token.nameEnd, end: token.nameEnd, text: ` style="${pinned}"` });
    }

    // SMIL color animations.
    if ((lower === 'animate' || lower === 'set' || lower === 'animatecolor') && !insideMask) {
      const target = attr(token, 'attributename')?.value.trim().toLowerCase();
      if (target && COLOR_ATTRIBUTES.has(target)) {
        for (const a of token.attrs) {
          if (['values', 'from', 'to'].includes(a.name.toLowerCase())) {
            animatesColor = true;
            const replaced = mapValue(a.value, null);
            if (replaced !== a.value)
              edits.push({ start: a.valueStart, end: a.valueEnd, text: replaced });
          }
        }
      }
    }

    // Colors that default to black without being inherited.
    if (!insideMask) {
      if (
        lower === 'stop' &&
        !attr(token, 'stop-color') &&
        !styleDeclares(styleAttr?.value, 'stop-color')
      ) {
        pendingStops.push(token);
      }
      if (
        (lower === 'feflood' || lower === 'fedropshadow') &&
        !attr(token, 'flood-color') &&
        !styleDeclares(styleAttr?.value, 'flood-color')
      ) {
        pendingFloods.push(token);
      }
    }

    if (!token.selfClosing) {
      stack.push({ name: lower, setsPaint: parentSetsPaint || setsPaintHere });
      if (lower === 'mask') maskDepth++;
      if (lower === 'style') styleDepth++;
    }
  }

  if (root === null) throw new SvgParseError('no <svg> root element', 0);

  // Unspecified fill means black, and currentColor is black inside <img>:
  // state both on the root so every inheriting element ends up light.
  const rootStyle = attr(root, 'style')?.value;
  let rootInsert = '';
  if (!attr(root, 'fill') && !styleDeclares(rootStyle, 'fill'))
    rootInsert += impliedAttribute('fill');
  if (usesCurrentColor && !attr(root, 'color') && !styleDeclares(rootStyle, 'color')) {
    rootInsert += impliedAttribute('color');
  }
  for (const [name, value] of Object.entries(options.rootAttributes ?? {})) {
    if (!attr(root, name)) rootInsert += ` ${name}="${value}"`;
  }
  if (rootInsert) edits.push({ start: root.nameEnd, end: root.nameEnd, text: rootInsert });

  for (const stop of pendingStops) {
    if (stylesheetSetsStopColor) continue;
    const text = impliedAttribute('stop-color');
    if (text) edits.push({ start: stop.nameEnd, end: stop.nameEnd, text });
  }
  for (const flood of pendingFloods) {
    if (stylesheetSetsFloodColor) continue;
    const text = impliedAttribute('flood-color');
    if (text) edits.push({ start: flood.nameEnd, end: flood.nameEnd, text });
  }
  for (const { token, inherits } of pendingMasks) {
    if (inherits) unsafe.add('mask-inherits-color');
    let pin = '';
    if (!attr(token, 'fill') && !styleDeclares(attr(token, 'style')?.value, 'fill'))
      pin += ' fill="#000000"';
    if (
      usesCurrentColor &&
      !attr(token, 'color') &&
      !styleDeclares(attr(token, 'style')?.value, 'color')
    ) {
      pin += ' color="#000000"';
    }
    if (pin) edits.push({ start: token.nameEnd, end: token.nameEnd, text: pin });
  }
  if (hasMask && stylesheetHasColors) unsafe.add('mask-with-stylesheet');

  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let svg = '';
  let cursor = 0;
  for (const edit of edits) {
    svg += source.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  svg += source.slice(cursor);

  return { svg, themed, unsafe: [...unsafe].sort(), slots, animatesColor };
}

/** True when the text looks like an SVG document (used for content sniffing). */
export function looksLikeSvg(head: string): boolean {
  const text = head.charCodeAt(0) === 0xfeff ? head.slice(1) : head;
  return /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE\s+svg[^>]*>\s*)?<(?:[\w-]+:)?svg[\s>]/i.test(
    text,
  );
}
