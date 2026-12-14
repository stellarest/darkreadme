/**
 * A small HTML tag tokenizer for the raw HTML found in Markdown: comments,
 * start and end tags with their attributes, and exact source offsets. It
 * reads tags and attributes only; it builds no tree and does not validate.
 * Quoted attribute values may contain `>`, `<` and newlines.
 */

export interface HtmlAttribute {
  /** Lowercased name. */
  name: string;
  /** Value with character references decoded; '' for a bare attribute. */
  value: string;
  /** Offsets of the raw value text (inside the quotes, if any); null for a bare attribute. */
  valueStart: number | null;
  valueEnd: number | null;
  quote: '"' | "'" | '' | null;
}

export type HtmlToken =
  | { type: 'comment'; start: number; end: number; body: string }
  | { type: 'other'; start: number; end: number }
  | {
      type: 'tag';
      start: number;
      end: number;
      /** Lowercased tag name. */
      name: string;
      closing: boolean;
      selfClosing: boolean;
      attributes: HtmlAttribute[];
    };

export type HtmlTag = Extract<HtmlToken, { type: 'tag' }>;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Decode the character references that matter in attribute values. */
export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body.startsWith('#')) {
      const code =
        body.charAt(1).toLowerCase() === 'x'
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
const isLetter = (c: string) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');

/** Elements whose content is text, not markup. */
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp']);

/**
 * Read one comment or tag that starts exactly at `at` (where `text[at]` is
 * `<`). Returns null when there is no complete tag there.
 */
export function readTag(text: string, at: number, limit = text.length): HtmlToken | null {
  if (text.charAt(at) !== '<') return null;
  if (text.startsWith('<!--', at)) {
    // `<!-->` and `<!--->` are (empty) comments too.
    const bodyStart = at + 4;
    for (const short of ['>', '->']) {
      if (text.startsWith(short, bodyStart) && bodyStart + short.length <= limit)
        return { type: 'comment', start: at, end: bodyStart + short.length, body: '' };
    }
    const close = text.indexOf('-->', bodyStart);
    if (close === -1 || close + 3 > limit) return null;
    return { type: 'comment', start: at, end: close + 3, body: text.slice(bodyStart, close) };
  }
  const next = text.charAt(at + 1);
  if (next === '!' || next === '?') {
    // Declarations, processing instructions, CDATA: skipped as a unit.
    const close = text.startsWith('<![CDATA[', at)
      ? text.indexOf(']]>', at) + 2
      : text.indexOf('>', at);
    if (close < at || close + 1 > limit) return null;
    return { type: 'other', start: at, end: close + 1 };
  }

  let i = at + 1;
  const closing = text.charAt(i) === '/';
  if (closing) i++;
  if (!isLetter(text.charAt(i))) return null;
  const nameStart = i;
  while (i < limit && !isSpace(text.charAt(i)) && text.charAt(i) !== '/' && text.charAt(i) !== '>')
    i++;
  const name = text.slice(nameStart, i).toLowerCase();
  if (!/^[a-z][a-z0-9:_.-]*$/.test(name)) return null;

  const attributes: HtmlAttribute[] = [];
  let selfClosing = false;
  for (;;) {
    while (i < limit && isSpace(text.charAt(i))) i++;
    if (i >= limit) return null;
    const c = text.charAt(i);
    if (c === '>') {
      return {
        type: 'tag',
        start: at,
        end: i + 1,
        name,
        closing,
        selfClosing,
        attributes,
      };
    }
    if (c === '/') {
      i++;
      selfClosing = text.charAt(i) === '>';
      continue;
    }
    selfClosing = false;
    const attrStart = i;
    // An attribute name may begin with `=` (a parse error that browsers accept).
    i++;
    while (
      i < limit &&
      !isSpace(text.charAt(i)) &&
      text.charAt(i) !== '/' &&
      text.charAt(i) !== '>' &&
      text.charAt(i) !== '='
    )
      i++;
    const attrName = text.slice(attrStart, i).toLowerCase();
    let j = i;
    while (j < limit && isSpace(text.charAt(j))) j++;
    if (text.charAt(j) !== '=') {
      attributes.push({
        name: attrName,
        value: '',
        valueStart: null,
        valueEnd: null,
        quote: null,
      });
      continue;
    }
    j++;
    while (j < limit && isSpace(text.charAt(j))) j++;
    const q = text.charAt(j);
    if (q === '"' || q === "'") {
      const close = text.indexOf(q, j + 1);
      if (close === -1 || close >= limit) return null;
      attributes.push({
        name: attrName,
        value: decodeEntities(text.slice(j + 1, close)),
        valueStart: j + 1,
        valueEnd: close,
        quote: q,
      });
      i = close + 1;
    } else {
      const valueStart = j;
      while (j < limit && !isSpace(text.charAt(j)) && text.charAt(j) !== '>') j++;
      attributes.push({
        name: attrName,
        value: decodeEntities(text.slice(valueStart, j)),
        valueStart,
        valueEnd: j,
        quote: '',
      });
      i = j;
    }
  }
}

/** Every comment and tag between `start` and `end`, in order. Text is skipped. */
export function* tokenizeHtml(
  text: string,
  start = 0,
  end = text.length,
): Generator<HtmlToken, void, undefined> {
  let i = start;
  while (i < end) {
    const lt = text.indexOf('<', i);
    if (lt === -1 || lt >= end) return;
    const token = readTag(text, lt, end);
    if (!token) {
      i = lt + 1;
      continue;
    }
    yield token;
    i = token.end;
    if (token.type === 'tag' && !token.closing && !token.selfClosing && RAW_TEXT.has(token.name)) {
      // Skip to the matching end tag: what is inside is text, not tags.
      const close = text.toLowerCase().indexOf(`</${token.name}`, i);
      i = close === -1 || close >= end ? end : close;
    }
  }
}

export function attribute(tag: HtmlTag, name: string): HtmlAttribute | undefined {
  return tag.attributes.find((a) => a.name === name);
}
