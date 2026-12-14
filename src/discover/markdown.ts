/**
 * Discovery, part 1: find every image reference in a Markdown document, with
 * exact source offsets (SPEC 4.1). Read-only.
 */

import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import type { Definition, Nodes } from 'mdast';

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
  /** `<!-- darkreadme-ignore -->` on the same line or the line before. */
  ignored: boolean;
}

const TAG =
  /<!--([\s\S]*?)-->|<(\/?)([a-zA-Z][\w:-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g;
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeEntities(text: string): string {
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
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

function parseAttributes(text: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const m of text.matchAll(ATTRIBUTE)) {
    const name = (m[1] as string).toLowerCase();
    if (!attrs.has(name)) attrs.set(name, decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''));
  }
  return attrs;
}

interface PictureState {
  themed: boolean;
  images: ImageReference[];
}

export function findImageReferences(markdown: string): ImageReference[] {
  const tree = fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });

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
    ref: Omit<ImageReference, 'line' | 'column' | 'inPicture' | 'inThemedPicture' | 'ignored'>,
  ) => {
    const line = lineOf(ref.start);
    const full: ImageReference = {
      ...ref,
      line,
      column: ref.start - (lineStarts[line - 1] as number) + 1,
      inPicture: pictures.length > 0,
      inThemedPicture: false,
      ignored: false,
    };
    const picture = pictures[pictures.length - 1];
    if (picture) picture.images.push(full);
    references.push(full);
  };

  const scanHtml = (start: number, end: number) => {
    const html = markdown.slice(start, end);
    for (const m of html.matchAll(TAG)) {
      const at = start + (m.index as number);
      if (m[1] !== undefined) {
        if (/^\s*darkreadme-ignore\s*$/.test(m[1])) ignoreLines.add(lineOf(at + m[0].length - 1));
        continue;
      }
      const closing = m[2] === '/';
      const name = (m[3] as string).toLowerCase();
      if (name === 'picture') {
        if (!closing) pictures.push({ themed: false, images: [] });
        else {
          const done = pictures.pop();
          if (done?.themed) for (const image of done.images) image.inThemedPicture = true;
        }
      } else if (!closing && name === 'source') {
        const media = parseAttributes(m[4] ?? '').get('media') ?? '';
        const picture = pictures[pictures.length - 1];
        if (picture && /prefers-color-scheme/i.test(media)) picture.themed = true;
      } else if (!closing && name === 'img') {
        const attrs = parseAttributes(m[4] ?? '');
        const src = attrs.get('src');
        if (src === undefined) continue;
        add({
          kind: 'html',
          src: src.trim(),
          alt: attrs.get('alt') ?? '',
          title: attrs.get('title') ?? null,
          start: at,
          end: at + m[0].length,
          definition: null,
        });
      }
    }
  };

  const visit = (node: Nodes) => {
    const position = node.position;
    if (node.type === 'html' && position) {
      scanHtml(position.start.offset as number, position.end.offset as number);
    } else if (node.type === 'image' && position) {
      add({
        kind: 'markdown',
        src: node.url,
        alt: node.alt ?? '',
        title: node.title ?? null,
        start: position.start.offset as number,
        end: position.end.offset as number,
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
          start: position.start.offset as number,
          end: position.end.offset as number,
          definition: {
            start: definition.position.start.offset as number,
            end: definition.position.end.offset as number,
          },
        });
      }
    }
    if ('children' in node) for (const child of node.children) visit(child);
  };
  visit(tree);
  // A <picture> left open at the end of the document still themes its images.
  for (const open of pictures)
    if (open.themed) for (const image of open.images) image.inThemedPicture = true;

  for (const ref of references) {
    ref.ignored = ignoreLines.has(ref.line) || ignoreLines.has(ref.line - 1);
  }
  return references;
}
