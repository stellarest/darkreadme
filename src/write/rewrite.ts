/**
 * Markdown rewriting (SPEC 4.4): replace the bytes of an image reference with
 * a single-line `<picture>`, or update the `srcset` of a `<picture>`
 * darkreadme wrote earlier. Everything else in the document stays byte for
 * byte as it was; the document is never re-serialized.
 */

import { extname } from 'node:path';
import { DARK_SOURCE_PREFIX, findImageReferences } from '../discover/markdown.js';

/** Escape text for a double-quoted HTML attribute that must stay on one line. */
export function escapeAttribute(text: string): string {
  return text
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '&#124;'); // a bare `|` would split a GFM table cell
}

const HEX = '0123456789ABCDEF';
// What CommonMark renderers leave unencoded in a URL.
const URL_SAFE = /[A-Za-z0-9!#$&'()*+,\-./:;=?@_~]/;

/**
 * Percent-encode a URL the way CommonMark renderers do: spaces, non-ASCII
 * characters and anything unsafe become UTF-8 `%XX`; existing valid `%XX`
 * escapes are kept as they are.
 */
export function normalizeUrl(url: string): string {
  let out = '';
  for (let i = 0; i < url.length; i++) {
    const c = url.charAt(i);
    if (c === '%' && /^[0-9a-fA-F]{2}$/.test(url.slice(i + 1, i + 3))) {
      out += c;
      continue;
    }
    if (URL_SAFE.test(c)) {
      out += c;
      continue;
    }
    const code = url.codePointAt(i) as number;
    const char = String.fromCodePoint(code);
    if (char.length === 2) i++;
    for (const byte of Buffer.from(char, 'utf8'))
      out += `%${HEX.charAt(byte >> 4)}${HEX.charAt(byte & 15)}`;
  }
  return out;
}

/** A URL for `srcset`, where spaces and commas separate candidates. */
export function srcsetUrl(url: string): string {
  return normalizeUrl(url).replace(/,/g, '%2C');
}

/** Split off the query and fragment: `a/b.png?raw=true#x` -> `a/b.png`, `?raw=true#x`. */
function splitUrl(url: string): { path: string; suffix: string } {
  const cut = url.search(/[?#]/);
  return cut === -1
    ? { path: url, suffix: '' }
    : { path: url.slice(0, cut), suffix: url.slice(cut) };
}

/** Insert `.dark` before the extension: `arch.png` -> `arch.dark.png`, `LICENSE` -> `LICENSE.dark`. */
function insertDark(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)}.dark${name.slice(dot)}` : `${name}.dark`;
}

/** File name of the generated variant of an image file. */
export function variantFileName(name: string): string {
  const ext = extname(name);
  return ext ? `${name.slice(0, -ext.length)}.dark${ext}` : `${name}.dark`;
}

/**
 * URL of the generated variant, from the URL the author wrote for the source:
 * `docs/logo.png?raw=true` -> `docs/logo.dark.png?raw=true`.
 */
export function generatedVariantUrl(src: string): string {
  const { path, suffix } = splitUrl(src.trim());
  const slash = path.lastIndexOf('/');
  return path.slice(0, slash + 1) + insertDark(path.slice(slash + 1)) + suffix;
}

/**
 * URL of an author-made variant next to the source: the source URL with its
 * last path segment replaced by the variant's file name, spelled as on disk
 * (the same Unicode normalization form as the repository stores it).
 */
export function siblingVariantUrl(src: string, fileName: string): string {
  const { path, suffix } = splitUrl(src.trim());
  const slash = path.lastIndexOf('/');
  return path.slice(0, slash + 1) + encodeURIComponent(fileName) + suffix;
}

/** The `<img>` written for a Markdown image. */
export function buildImg(src: string, alt: string, title: string | null): string {
  const titleAttr = title !== null && title !== '' ? ` title="${escapeAttribute(title)}"` : '';
  return `<img src="${escapeAttribute(normalizeUrl(src))}" alt="${escapeAttribute(alt)}"${titleAttr}>`;
}

/**
 * The `<picture>` darkreadme writes. `darkUrl` is already srcset-encoded.
 * With `blockBreak` (a line ending plus the container prefix of the next
 * line), `<picture>` stands alone on its line so that a line that began an
 * HTML block still begins one.
 */
export function buildPicture(darkUrl: string, img: string, blockBreak = ''): string {
  return `<picture>${blockBreak}${DARK_SOURCE_PREFIX.slice('<picture>'.length)}${escapeAttribute(darkUrl)}">${img}</picture>`;
}

/**
 * What goes between `<picture>` and `<source>` for an `<img>` at `offset`
 * that begins an HTML block: the line ending used there, then the line's
 * container prefix with list markers turned into spaces and block-quote
 * markers kept (`> - <img>` continues as `>   `).
 */
export function blockBreakAt(text: string, offset: number): string {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const prefix = text.slice(lineStart, offset).replace(/[^ \t>]/g, ' ');
  const lineEnd = text.indexOf('\n', offset);
  const crlf =
    lineEnd !== -1 ? text.charAt(lineEnd - 1) === '\r' : /\r\n/.test(text) && !/[^\r]\n/.test(text);
  return `${crlf ? '\r\n' : '\n'}${prefix}`;
}

export interface Edit {
  /** Offsets in the original document. */
  start: number;
  end: number;
  text: string;
  /** `wrap`: the reference becomes a `<picture>`. `srcset`: a darkreadme `<picture>` points elsewhere. */
  kind: 'wrap' | 'srcset';
  /** The `srcset` URL the edited reference must have afterwards (decoded). */
  srcset: string;
}

export class OverlappingEditsError extends Error {}

/** Apply edits at their original offsets. Throws if two edits overlap. */
export function applyEdits(text: string, edits: readonly Edit[]): string {
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let out = '';
  let at = 0;
  for (const edit of sorted) {
    if (edit.start < at) throw new OverlappingEditsError(`edits overlap at offset ${edit.start}`);
    out += text.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return out + text.slice(at);
}

/**
 * Apply the edits and check the result by parsing it again: every edited
 * reference must now be the image of a darkreadme `<picture>` whose `srcset`
 * is the expected one, and no image reference may have appeared or vanished.
 * Returns the new text, or the problems found (then nothing must be written).
 */
export function rewriteMarkdown(
  text: string,
  edits: readonly Edit[],
): { text: string; problems: string[] } {
  let next: string;
  try {
    next = applyEdits(text, edits);
  } catch (error) {
    return { text, problems: [(error as Error).message] };
  }
  const before = findImageReferences(text);
  const after = findImageReferences(next);
  const problems: string[] = [];
  if (after.length !== before.length)
    problems.push(`${before.length} image references before rewriting, ${after.length} after`);
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  let delta = 0;
  for (const edit of sorted) {
    const start = edit.start + delta;
    const end = start + edit.text.length;
    delta += edit.text.length - (edit.end - edit.start);
    const found = after.find((ref) =>
      edit.kind === 'wrap'
        ? ref.compactPicture?.start === start && ref.compactPicture.end === end
        : ref.compactPicture?.srcsetStart === start && ref.compactPicture.srcsetEnd === end,
    );
    if (!found) problems.push(`the rewritten reference at offset ${start} does not parse back`);
    else if (found.compactPicture?.srcset !== edit.srcset)
      problems.push(`the rewritten reference at offset ${start} has the wrong srcset`);
  }
  return problems.length > 0 ? { text, problems } : { text: next, problems };
}
