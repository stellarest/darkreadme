/**
 * Discovery, part 1: find every image reference in a Markdown document, with
 * exact source offsets (SPEC 4.1). Read-only.
 */

import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import type { Definition, Nodes } from 'mdast';
import { attribute, readTag, tokenizeHtml } from './html.js';

export type ReferenceKind = 'markdown' | 'markdown-reference' | 'html';

export interface ImageReference {
  kind: ReferenceKind;
  /** Image URL as the author wrote it (Markdown escapes and HTML entities decoded). */
  src: string;
  alt: string;
  title: string | null;
  /** Offsets of the reference in the document: `![..](..)`, `![..][..]` or `<img ...>`. */
  start: number;
  end: number;
  /** 1-based position of `start`. */
  line: number;
  column: number;
  /** For reference-style images: offsets of the `[label]: url` definition. */
  definition: { start: number; end: number } | null;
  /** The reference sits inside a <picture> element. */
  inPicture: boolean;
  /** ...and that <picture> has a `prefers-color-scheme` <source>. */
  inThemedPicture: boolean;
  /**
   * `<!-- darkreadme-ignore -->` on the same line, or on the nearest non-blank
   * line before when that line has no image of its own.
   */
  ignored: boolean;
  /** The `<img>` is the image of a `<picture>` in the shape darkreadme writes. */
  compactPicture: CompactPicture | null;
  /**
   * The `<img>` begins an HTML block (CommonMark type 7: the tag alone on its
   * line). A replacement must begin the block the same way, or the block
   * turns into a paragraph and its other lines are read as Markdown.
   */
  startsHtmlBlock: boolean;
}

/**
 * The exact `<picture>` darkreadme writes (SPEC 4.4): one line, or, when it
 * begins an HTML block, `<picture>` alone on the first line and the rest on
 * the next. Only a picture of exactly this shape can be darkreadme's own;
 * whether it is, the caller decides from where its `srcset` points.
 */
export interface CompactPicture {
  /** Offsets of the whole `<picture>...</picture>`. */
  start: number;
  end: number;
  /** The `srcset` value, decoded, and the offsets of its raw text. */
  srcset: string;
  srcsetStart: number;
  srcsetEnd: number;
}

export const DARK_SOURCE_PREFIX = '<picture><source media="(prefers-color-scheme: dark)" srcset="';

function matchCompactPicture(
  markdown: string,
  at: number,
): (CompactPicture & { imgStart: number }) | null {
  if (!markdown.startsWith('<picture>', at)) return null;
  // The block form puts `<picture>` alone on its line (see startsHtmlBlock).
  const lineBreak = /^\r?\n[ \t>]*/.exec(markdown.slice(at + 9, at + 9 + 200));
  const sourceAt = at + 9 + (lineBreak ? lineBreak[0].length : 0);
  if (!markdown.startsWith(DARK_SOURCE_PREFIX.slice(9), sourceAt)) return null;
  const source = readTag(markdown, sourceAt);
  if (!source || source.type !== 'tag' || source.name !== 'source') return null;
  const srcset = attribute(source, 'srcset');
  if (
    source.attributes.length !== 2 ||
    srcset?.quote !== '"' ||
    srcset.valueEnd === null ||
    srcset.valueStart === null ||
    markdown.slice(srcset.valueEnd, source.end) !== '">'
  )
    return null;
  const img = readTag(markdown, source.end);
  if (!img || img.type !== 'tag' || img.name !== 'img' || img.closing) return null;
  if (!markdown.startsWith('</picture>', img.end)) return null;
  return {
    start: at,
    end: img.end + '</picture>'.length,
    srcset: srcset.value,
    srcsetStart: srcset.valueStart,
    srcsetEnd: srcset.valueEnd,
    imgStart: img.start,
  };
}

interface PictureState {
  themed: boolean;
  images: ImageReference[];
  compact: (CompactPicture & { imgStart: number }) | null;
}

export function findImageReferences(markdown: string): ImageReference[] {
  // The parser drops a leading byte order mark and counts offsets without it.
  const bom = markdown.charCodeAt(0) === 0xfeff ? 1 : 0;
  const tree = fromMarkdown(bom ? markdown.slice(1) : markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const offset = (point: { offset?: number | undefined }) => (point.offset as number) + bom;

  // Line starts, for mapping offsets to lines.
  const lineStarts = [0];
  for (let i = 0; i < markdown.length; i++)
    if (markdown.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const lineOf = (offset: number) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((lineStarts[mid] as number) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  const definitions = new Map<string, Definition>();
  const collectDefinitions = (node: Nodes) => {
    if (node.type === 'definition' && !definitions.has(node.identifier))
      definitions.set(node.identifier, node);
    if ('children' in node) for (const child of node.children) collectDefinitions(child);
  };
  collectDefinitions(tree);

  const references: ImageReference[] = [];
  const ignoreLines = new Set<number>();
  const pictures: PictureState[] = [];

  const add = (
    ref: Omit<
      ImageReference,
      | 'line'
      | 'column'
      | 'inPicture'
      | 'inThemedPicture'
      | 'ignored'
      | 'compactPicture'
      | 'startsHtmlBlock'
    > & { startsHtmlBlock?: boolean },
  ) => {
    const line = lineOf(ref.start);
    const picture = pictures[pictures.length - 1];
    let compactPicture: CompactPicture | null = null;
    if (ref.kind === 'html' && picture?.compact && picture.compact.imgStart === ref.start) {
      const { start, end, srcset, srcsetStart, srcsetEnd } = picture.compact;
      compactPicture = { start, end, srcset, srcsetStart, srcsetEnd };
    }
    const full: ImageReference = {
      ...ref,
      line,
      column: ref.start - (lineStarts[line - 1] as number) + 1,
      inPicture: pictures.length > 0,
      inThemedPicture: false,
      ignored: false,
      compactPicture,
      startsHtmlBlock: ref.startsHtmlBlock ?? false,
    };
    if (picture) picture.images.push(full);
    references.push(full);
  };

  const scanHtml = (start: number, end: number, block: boolean) => {
    for (const token of tokenizeHtml(markdown, start, end)) {
      if (token.type === 'comment') {
        if (/^\s*darkreadme-ignore\s*$/.test(token.body)) ignoreLines.add(lineOf(token.end - 1));
        continue;
      }
      if (token.type !== 'tag') continue;
      if (token.name === 'picture') {
        if (!token.closing)
          pictures.push({
            themed: false,
            images: [],
            compact: matchCompactPicture(markdown, token.start),
          });
        else {
          const done = pictures.pop();
          if (done?.themed) for (const image of done.images) image.inThemedPicture = true;
        }
      } else if (!token.closing && token.name === 'source') {
        const media = attribute(token, 'media')?.value ?? '';
        const picture = pictures[pictures.length - 1];
        if (picture && /prefers-color-scheme/i.test(media)) picture.themed = true;
      } else if (!token.closing && token.name === 'img') {
        const src = attribute(token, 'src');
        if (src === undefined) continue;
        add({
          kind: 'html',
          src: src.value.trim(),
          alt: attribute(token, 'alt')?.value ?? '',
          title: attribute(token, 'title')?.value ?? null,
          start: token.start,
          end: token.end,
          definition: null,
          startsHtmlBlock: block && /^[ \t]*$/.test(markdown.slice(start, token.start)),
        });
      }
    }
  };

  // Containers whose `html` children are HTML blocks, not inline HTML.
  const FLOW = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition']);
  const visit = (node: Nodes, parent: Nodes | null) => {
    const position = node.position;
    if (node.type === 'html' && position) {
      scanHtml(offset(position.start), offset(position.end), FLOW.has(parent?.type ?? 'root'));
    } else if (node.type === 'image' && position) {
      add({
        kind: 'markdown',
        src: node.url,
        alt: node.alt ?? '',
        title: node.title ?? null,
        start: offset(position.start),
        end: offset(position.end),
        definition: null,
      });
    } else if (node.type === 'imageReference' && position) {
      const definition = definitions.get(node.identifier);
      if (definition?.position) {
        add({
          kind: 'markdown-reference',
          src: definition.url,
          alt: node.alt ?? '',
          title: definition.title ?? null,
          start: offset(position.start),
          end: offset(position.end),
          definition: {
            start: offset(definition.position.start),
            end: offset(definition.position.end),
          },
        });
      }
    }
    if ('children' in node) for (const child of node.children) visit(child, node);
  };
  visit(tree, null);
  // A <picture> left open at the end of the document still themes its images.
  for (const open of pictures)
    if (open.themed) for (const image of open.images) image.inThemedPicture = true;

  // The comment applies on its own line, on the line after it and, across
  // blank lines, on the nearest line with something on it: formatters such as
  // Prettier put a blank line after a comment that stands on its own line. A
  // comment on the line of an image is that image's alone: it does not reach
  // the next line, with or without a blank line in between.
  const imageLines = new Set(references.map((ref) => ref.line));
  const isBlank = (line: number): boolean =>
    markdown.slice(lineStarts[line - 1] as number, lineStarts[line] ?? markdown.length).trim() ===
    '';
  for (const ref of references) {
    if (ignoreLines.has(ref.line)) {
      ref.ignored = true;
      continue;
    }
    let before = ref.line - 1;
    while (before >= 1 && isBlank(before)) before--;
    ref.ignored = before >= 1 && ignoreLines.has(before) && !imageLines.has(before);
  }
  return references;
}
