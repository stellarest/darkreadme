/**
 * A small, tolerant XML tokenizer that records exact source offsets.
 *
 * The SVG transform edits color values in place and must leave every other
 * byte of the file untouched, so it works on offsets into the original text
 * instead of parsing to a tree and serializing again.
 */

export interface SvgAttribute {
  /** Name as written, e.g. `xlink:href`. */
  name: string;
  /** Raw value between the quotes (entities not decoded). */
  value: string;
  /** Offsets of the value, excluding the quotes. */
  valueStart: number;
  valueEnd: number;
}

export type SvgToken =
  | {
      type: 'open';
      /** Local name without namespace prefix, as written (case preserved). */
      name: string;
      attrs: SvgAttribute[];
      start: number;
      end: number;
      /** Offset right after the tag name, where new attributes can be inserted. */
      nameEnd: number;
      selfClosing: boolean;
    }
  | { type: 'close'; name: string; start: number; end: number }
  | { type: 'text'; start: number; end: number }
  | { type: 'cdata'; start: number; end: number; contentStart: number; contentEnd: number }
  | { type: 'comment' | 'pi' | 'doctype'; start: number; end: number };

export class SvgParseError extends Error {
  constructor(message: string, offset: number) {
    super(`${message} at offset ${offset}`);
    this.name = 'SvgParseError';
  }
}

const NAME_CHAR = /[^\s/>=<"']/;

function localName(name: string): string {
  const colon = name.indexOf(':');
  return colon === -1 ? name : name.slice(colon + 1);
}

export function tokenizeSvg(src: string): SvgToken[] {
  const tokens: SvgToken[] = [];
  const n = src.length;
  let i = 0;
  while (i < n) {
    if (src.charCodeAt(i) !== 60 /* < */) {
      let end = src.indexOf('<', i);
      if (end === -1) end = n;
      tokens.push({ type: 'text', start: i, end });
      i = end;
      continue;
    }
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      if (end === -1) throw new SvgParseError('unterminated comment', i);
      tokens.push({ type: 'comment', start: i, end: end + 3 });
      i = end + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i + 9);
      if (end === -1) throw new SvgParseError('unterminated CDATA section', i);
      tokens.push({ type: 'cdata', start: i, end: end + 3, contentStart: i + 9, contentEnd: end });
      i = end + 3;
      continue;
    }
    if (src.startsWith('<?', i)) {
      const end = src.indexOf('?>', i + 2);
      if (end === -1) throw new SvgParseError('unterminated processing instruction', i);
      tokens.push({ type: 'pi', start: i, end: end + 2 });
      i = end + 2;
      continue;
    }
    if (src.startsWith('<!', i)) {
      // DOCTYPE, possibly with an internal subset in [ ... ].
      let j = i + 2;
      let bracket = 0;
      let quote = '';
      for (; j < n; j++) {
        const c = src.charAt(j);
        if (quote) {
          if (c === quote) quote = '';
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '[') bracket++;
        else if (c === ']') bracket--;
        else if (c === '>' && bracket <= 0) break;
      }
      if (j >= n) throw new SvgParseError('unterminated declaration', i);
      tokens.push({ type: 'doctype', start: i, end: j + 1 });
      i = j + 1;
      continue;
    }
    if (src.charAt(i + 1) === '/') {
      const end = src.indexOf('>', i + 2);
      if (end === -1) throw new SvgParseError('unterminated closing tag', i);
      const name = src.slice(i + 2, end).trim();
      if (name === '') throw new SvgParseError('closing tag without a name', i);
      tokens.push({ type: 'close', name: localName(name), start: i, end: end + 1 });
      i = end + 1;
      continue;
    }

    // Opening tag.
    let j = i + 1;
    while (j < n && NAME_CHAR.test(src.charAt(j))) j++;
    const name = src.slice(i + 1, j);
    if (name === '') throw new SvgParseError('tag without a name', i);
    const nameEnd = j;
    const attrs: SvgAttribute[] = [];
    let selfClosing = false;
    for (;;) {
      while (j < n && /\s/.test(src.charAt(j))) j++;
      if (j >= n) throw new SvgParseError(`unterminated <${name}> tag`, i);
      const c = src.charAt(j);
      if (c === '>') {
        j++;
        break;
      }
      if (c === '/') {
        if (src.charAt(j + 1) !== '>') throw new SvgParseError(`stray "/" in <${name}>`, j);
        selfClosing = true;
        j += 2;
        break;
      }
      const attrStart = j;
      while (j < n && NAME_CHAR.test(src.charAt(j))) j++;
      const attrName = src.slice(attrStart, j);
      if (attrName === '') throw new SvgParseError(`malformed attribute in <${name}>`, j);
      while (j < n && /\s/.test(src.charAt(j))) j++;
      if (src.charAt(j) !== '=')
        throw new SvgParseError(`attribute ${attrName} without a value`, j);
      j++;
      while (j < n && /\s/.test(src.charAt(j))) j++;
      const quote = src.charAt(j);
      if (quote !== '"' && quote !== "'")
        throw new SvgParseError(`unquoted attribute ${attrName}`, j);
      const valueStart = j + 1;
      const valueEnd = src.indexOf(quote, valueStart);
      if (valueEnd === -1) throw new SvgParseError(`unterminated attribute ${attrName}`, j);
      attrs.push({ name: attrName, value: src.slice(valueStart, valueEnd), valueStart, valueEnd });
      j = valueEnd + 1;
    }
    tokens.push({
      type: 'open',
      name: localName(name),
      attrs,
      start: i,
      end: j,
      nameEnd,
      selfClosing,
    });
    i = j;
  }
  return tokens;
}
