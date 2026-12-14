import { micromark } from 'micromark';
import { gfm, gfmHtml } from 'micromark-extension-gfm';
import { describe, expect, it } from 'vitest';
import { readTag, tokenizeHtml, type HtmlTag } from '../src/discover/html.js';
import { findImageReferences } from '../src/discover/markdown.js';
import {
  applyEdits,
  blockBreakAt,
  buildImg,
  buildPicture,
  escapeAttribute,
  generatedVariantUrl,
  normalizeUrl,
  OverlappingEditsError,
  rewriteMarkdown,
  siblingVariantUrl,
  srcsetUrl,
  variantFileName,
  type Edit,
} from '../src/write/rewrite.js';

const tags = (html: string) =>
  [...tokenizeHtml(html)].filter((t): t is HtmlTag => t.type === 'tag');

describe('HTML tag tokenizer', () => {
  it('reads quoted, unquoted and bare attributes with exact value offsets', () => {
    const html = `<img src="a.png" alt='it"s' width=200 hidden data-x = "y">`;
    const [tag] = tags(html);
    expect(tag).toMatchObject({ name: 'img', closing: false, start: 0, end: html.length });
    expect(tag!.attributes.map((a) => [a.name, a.value, a.quote])).toEqual([
      ['src', 'a.png', '"'],
      ['alt', 'it"s', "'"],
      ['width', '200', ''],
      ['hidden', '', null],
      ['data-x', 'y', '"'],
    ]);
    const src = tag!.attributes[0]!;
    expect(html.slice(src.valueStart!, src.valueEnd!)).toBe('a.png');
  });

  it('does not end a tag at a > inside quotes, and allows newlines', () => {
    const html = '<img alt="a > b" title=\'<x>\'\n  src="c.png"> after';
    const [tag] = tags(html);
    expect(html.slice(tag!.start, tag!.end)).toBe('<img alt="a > b" title=\'<x>\'\n  src="c.png">');
    expect(tag!.attributes.map((a) => a.value)).toEqual(['a > b', '<x>', 'c.png']);
  });

  it('decodes character references in values, case-folds names', () => {
    const [tag] = tags('<IMG SRC="x.png?a=1&amp;b=2" ALT="&lt;&#x41;&#66;&gt;">');
    expect(tag!.name).toBe('img');
    expect(tag!.attributes.map((a) => [a.name, a.value])).toEqual([
      ['src', 'x.png?a=1&b=2'],
      ['alt', '<AB>'],
    ]);
  });

  it('reads comments, end tags and self-closing tags; skips text and declarations', () => {
    const tokens = [...tokenizeHtml('<!-- c --><!DOCTYPE html>a < b <br/></p><img src=x />')];
    expect(
      tokens.map((t) =>
        t.type === 'tag' ? `${t.closing ? '/' : ''}${t.name}${t.selfClosing ? '/' : ''}` : t.type,
      ),
    ).toEqual(['comment', 'other', 'br/', '/p', 'img/']);
    expect(tokens[0]).toMatchObject({ type: 'comment', body: ' c ' });
  });

  it('treats the content of script, style and textarea as text', () => {
    expect(
      tags(
        '<script>var s = "<img src=no.png>";</script><textarea><img src=no2.png></textarea><img src=yes.png>',
      ).map((t) => `${t.closing ? '/' : ''}${t.name}`),
    ).toEqual(['script', '/script', 'textarea', '/textarea', 'img']);
  });

  it('returns null for something that is not a complete tag', () => {
    expect(readTag('<img src="unterminated', 0)).toBeNull();
    expect(readTag('< img>', 0)).toBeNull();
    expect(readTag('<1a>', 0)).toBeNull();
    expect(readTag('text', 0)).toBeNull();
  });
});

describe('discovery details needed for rewriting', () => {
  it('reports offsets that include a leading byte order mark', () => {
    for (const md of ['﻿![a](x.png)\n', '﻿hi\r\n<img src="x.png">\r\n']) {
      const [ref] = findImageReferences(md);
      expect(md.slice(ref!.start, ref!.end)).toMatch(/^(!\[a\]\(x\.png\)|<img src="x\.png">)$/);
    }
  });

  it('finds an <img> whose attribute values hold a >', () => {
    const md = 'Text <img alt="1 > 0" src="x.png"> more\n';
    const [ref] = findImageReferences(md);
    expect(ref).toMatchObject({ src: 'x.png', alt: '1 > 0' });
    expect(md.slice(ref!.start, ref!.end)).toBe('<img alt="1 > 0" src="x.png">');
  });

  it('recognizes exactly the <picture> shape darkreadme writes', () => {
    const ours =
      '<picture><source media="(prefers-color-scheme: dark)" srcset="a.dark.png?x=1&amp;y=2"><img src="a.png" alt=""></picture>';
    const [ref] = findImageReferences(`Hi ${ours}\n`);
    expect(ref!.inThemedPicture).toBe(true);
    expect(ref!.compactPicture).toMatchObject({
      start: 3,
      end: 3 + ours.length,
      srcset: 'a.dark.png?x=1&y=2',
    });
    const md = `Hi ${ours}`;
    const p = ref!.compactPicture!;
    expect(md.slice(p.srcsetStart, p.srcsetEnd)).toBe('a.dark.png?x=1&amp;y=2');

    for (const other of [
      '<picture> <source media="(prefers-color-scheme: dark)" srcset="a.dark.png"><img src="a.png"></picture>',
      '<picture>\n\n<source media="(prefers-color-scheme: dark)" srcset="a.dark.png"><img src="a.png"></picture>',
      '<picture><source srcset="a.dark.png" media="(prefers-color-scheme: dark)"><img src="a.png"></picture>',
      '<picture><source media="(prefers-color-scheme: dark)" srcset="a.dark.png"><source media="(prefers-color-scheme: light)" srcset="a.png"><img src="a.png"></picture>',
      '<picture><source media="(prefers-color-scheme: dark)" srcset="a.dark.png"><img src="a.png"> </picture>',
    ]) {
      const [r] = findImageReferences(other);
      expect(r!.inThemedPicture).toBe(true);
      expect(r!.compactPicture).toBeNull();
    }
  });
});

describe('URLs and attributes', () => {
  it('escapes attribute text and keeps it on one line', () => {
    expect(escapeAttribute('a "b" & <c> | d\r\ne\nf')).toBe(
      'a &quot;b&quot; &amp; &lt;c&gt; &#124; d e f',
    );
  });

  it('percent-encodes like a CommonMark renderer, keeping valid escapes', () => {
    expect(normalizeUrl('docs/my image (1).png')).toBe('docs/my%20image%20(1).png');
    expect(normalizeUrl('docs/my%20image.png')).toBe('docs/my%20image.png');
    expect(normalizeUrl('100%.png')).toBe('100%25.png');
    expect(normalizeUrl('그림.png')).toBe('%EA%B7%B8%EB%A6%BC.png');
    expect(normalizeUrl('a.png?raw=true&x=1#frag')).toBe('a.png?raw=true&x=1#frag');
    expect(normalizeUrl('a"b<c>|d.png')).toBe('a%22b%3Cc%3E%7Cd.png');
    expect(normalizeUrl('😀.png')).toBe('%F0%9F%98%80.png');
  });

  it('encodes spaces and commas in srcset URLs', () => {
    expect(srcsetUrl('img/a b,c.dark.png')).toBe('img/a%20b%2Cc.dark.png');
  });

  it('derives the variant URL and keeps query and fragment', () => {
    expect(generatedVariantUrl('logo.png?raw=true')).toBe('logo.dark.png?raw=true');
    expect(generatedVariantUrl('./docs/a.b/arch.svg#x')).toBe('./docs/a.b/arch.dark.svg#x');
    expect(generatedVariantUrl('/docs/my%20image.PNG')).toBe('/docs/my%20image.dark.PNG');
    expect(generatedVariantUrl('docs/noext')).toBe('docs/noext.dark');
    expect(generatedVariantUrl('docs/.hidden')).toBe('docs/.hidden.dark');
    expect(variantFileName('arch.png')).toBe('arch.dark.png');
    expect(variantFileName('noext')).toBe('noext.dark');
    expect(variantFileName('.hidden')).toBe('.hidden.dark');
    expect(siblingVariantUrl('docs/logo.png?raw=true', 'logo dark.png')).toBe(
      'docs/logo%20dark.png?raw=true',
    );
  });

  it('builds the <img> and <picture> of SPEC 4.4', () => {
    expect(
      buildPicture('docs/arch.dark.png', buildImg('docs/arch.png', 'Architecture', null)),
    ).toBe(
      '<picture><source media="(prefers-color-scheme: dark)" srcset="docs/arch.dark.png"><img src="docs/arch.png" alt="Architecture"></picture>',
    );
    expect(buildImg('a b.png', 'x & "y"', 'T <1>')).toBe(
      '<img src="a%20b.png" alt="x &amp; &quot;y&quot;" title="T &lt;1&gt;">',
    );
  });
});

/** Wrap every reference the way the planner does. */
function wrapAll(md: string): { text: string; problems: string[]; edits: Edit[] } {
  const edits: Edit[] = findImageReferences(md).map((ref) => {
    const srcset = srcsetUrl(generatedVariantUrl(ref.src));
    const img =
      ref.kind === 'html' ? md.slice(ref.start, ref.end) : buildImg(ref.src, ref.alt, ref.title);
    return {
      start: ref.start,
      end: ref.end,
      text: buildPicture(srcset, img, ref.startsHtmlBlock ? blockBreakAt(md, ref.start) : ''),
      kind: 'wrap',
      srcset,
    };
  });
  return { ...rewriteMarkdown(md, edits), edits };
}

/**
 * Render both documents (CommonMark + GFM, raw HTML kept) and compare them
 * once the <picture>/<source> wrappers are removed and the two spellings of
 * <img> are unified: the rewrite must not change how anything else renders.
 */
function expectSameRendering(before: string, after: string) {
  const render = (md: string) =>
    micromark(md, { allowDangerousHtml: true, extensions: [gfm()], htmlExtensions: [gfmHtml()] })
      .replace(/<picture>\s*<source media="\(prefers-color-scheme: dark\)" srcset="[^"]*">/g, '')
      .replace(/<\/picture>/g, '')
      .replace(/<img ([^>]*?)\s*\/>/g, '<img $1>')
      .replace(/&#124;/g, '|');
  expect(render(after)).toBe(render(before));
}

/** Text outside the edited ranges must be unchanged, byte for byte. */
function expectOnlyEditsChanged(before: string, after: string, edits: readonly Edit[]) {
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  let rebuilt = '';
  let at = 0;
  let outAt = 0;
  for (const edit of sorted) {
    const keep = before.slice(at, edit.start);
    expect(after.slice(outAt, outAt + keep.length)).toBe(keep);
    rebuilt += keep + edit.text;
    outAt += keep.length + edit.text.length;
    at = edit.end;
  }
  rebuilt += before.slice(at);
  expect(after).toBe(rebuilt);
}

describe('rewriteMarkdown', () => {
  const FORMS = [
    ['inline', '![Arch](docs/arch.png)'],
    ['with title', '![Arch](docs/arch.png "The title")'],
    ['angle brackets', '![Arch](<docs/my arch.png>)'],
    ['reference style', '![Arch][arch]\n\n[arch]: docs/arch.png "T"'],
    ['collapsed reference', '![arch][]\n\n[arch]: docs/arch.png'],
    ['inside a link', '[![Arch](docs/arch.png)](https://example.com)'],
    ['in a table', '| a | b |\n| - | - |\n| ![x \\| y](docs/arch.png) | z |'],
    ['in a list', '- one\n- ![Arch](docs/arch.png) two'],
    ['in a block quote', '> quote\n> ![Arch](docs/arch.png)'],
    ['HTML img', '<p align="center">\n  <img src="docs/arch.png" width="200" alt="A">\n</p>'],
    ['HTML img in a link', '<a href="https://x.test"><img src="docs/arch.png"/></a>'],
    ['query and fragment', '![a](logo.png?raw=true)'],
    ['Korean, spaces, commas', '![a](<그림/a b,c.png>)'],
    ['HTML img beginning an HTML block', '<img src="docs/arch.png"/>\n*not emphasis*\n\nText'],
    ['HTML img in a block quote block', '> <img src="docs/arch.png">\n> *raw*\n'],
    ['HTML img in a list item block', '- <img src="docs/arch.png">\n  *raw*\n'],
    ['indented HTML img block', '   <img src="docs/arch.png" width="70%" />\n'],
  ] as const;

  for (const [name, md] of FORMS) {
    it(`wraps ${name} and parses back as a darkreadme <picture>`, () => {
      const before = findImageReferences(md);
      expect(before).toHaveLength(1);
      const { text, problems, edits } = wrapAll(md);
      expect(problems).toEqual([]);
      expectOnlyEditsChanged(md, text, edits);
      const after = findImageReferences(text);
      expect(after).toHaveLength(1);
      const ref = after[0]!;
      expect(ref.kind).toBe('html');
      expect(ref.inThemedPicture).toBe(true);
      expect(ref.compactPicture?.srcset).toBe(srcsetUrl(generatedVariantUrl(before[0]!.src)));
      // the light image is the original one
      expect(decodeURIComponent(ref.src)).toBe(decodeURIComponent(normalizeUrl(before[0]!.src)));
      expect(ref.alt).toBe(before[0]!.alt);
      // a second pass finds nothing left to wrap outside a <picture>
      expect(after.every((r) => r.inPicture)).toBe(true);
      expectSameRendering(md, text);
    });
  }

  it('keeps an HTML block an HTML block: <picture> alone on the first line', () => {
    const md =
      'Intro.\n\n<img width="90%" src="a.svg"/>\n<img width="90%" src="b.svg"/>\n\nAfter.\n';
    const { text, problems } = wrapAll(md);
    expect(problems).toEqual([]);
    expect(text).toBe(
      'Intro.\n\n<picture>\n<source media="(prefers-color-scheme: dark)" srcset="a.dark.svg"><img width="90%" src="a.svg"/></picture>\n' +
        '<picture><source media="(prefers-color-scheme: dark)" srcset="b.dark.svg"><img width="90%" src="b.svg"/></picture>\n\nAfter.\n',
    );
    expectSameRendering(md, text);
    // and it is recognized as darkreadme's own on the next run
    expect(findImageReferences(text).map((r) => r.compactPicture?.srcset)).toEqual([
      'a.dark.svg',
      'b.dark.svg',
    ]);
  });

  it('continues a block quote or list item on the second line, with its line ending', () => {
    expect(blockBreakAt('> - <img src=x>\n', 4)).toBe('\n>   ');
    expect(blockBreakAt('1. <img src=x>\r\nmore', 3)).toBe('\r\n   ');
    expect(blockBreakAt('a\r\n<img src=x>', 3)).toBe('\r\n');
    expect(blockBreakAt('a\n<img src=x>', 2)).toBe('\n');
    const md = '# T\r\n\r\n> <img src="a.png">\r\n> raw\r\n';
    const { text } = wrapAll(md);
    expect(text).toBe(
      '# T\r\n\r\n> <picture>\r\n> <source media="(prefers-color-scheme: dark)" srcset="a.dark.png"><img src="a.png"></picture>\r\n> raw\r\n',
    );
    expectSameRendering(md, text);
  });

  it('marks only an <img> that begins an HTML block', () => {
    const refs = findImageReferences(
      '<img src="a.png">\n<img src="b.png">\n\nText <img src="c.png">\n\n<p><img src="d.png"></p>\n',
    );
    expect(refs.map((r) => [r.src, r.startsHtmlBlock])).toEqual([
      ['a.png', true],
      ['b.png', false],
      ['c.png', false],
      ['d.png', false],
    ]);
  });

  it('keeps the reference definition of a reference-style image', () => {
    const { text } = wrapAll('![Arch][arch]\n\n[arch]: docs/arch.png "T"\n');
    expect(text).toContain('\n\n[arch]: docs/arch.png "T"\n');
    expect(text).toContain('title="T"');
  });

  it('keeps the original <img> text verbatim', () => {
    const img = '<img src="docs/arch.png" width="200" align="right" alt="A"/>';
    expect(wrapAll(`x ${img} y`).text).toBe(
      `x <picture><source media="(prefers-color-scheme: dark)" srcset="docs/arch.dark.png">${img}</picture> y`,
    );
  });

  it('keeps a table row intact when the alt text holds a pipe', () => {
    const md = '| a | b |\n| - | - |\n| ![x \\| y](i.png) | z |\n';
    const { text } = wrapAll(md);
    expect(text).toContain('alt="x &#124; y"');
    expect(text.split('\n')[2]!.endsWith('| z |')).toBe(true);
  });

  it('turns a multi-line alt into one line', () => {
    const { text } = wrapAll('> ![two\n> lines](a.png)\n');
    expect(text).toBe(
      '> <picture><source media="(prefers-color-scheme: dark)" srcset="a.dark.png"><img src="a.png" alt="two lines"></picture>\n',
    );
  });

  it('preserves CRLF line endings and a byte order mark', () => {
    const md = '﻿# T\r\n\r\n![a](a.png)\r\n\r\n<img src="b.png">\r\n';
    const { text, problems } = wrapAll(md);
    expect(problems).toEqual([]);
    expect(text.startsWith('﻿# T\r\n\r\n<picture>')).toBe(true);
    expect(text.endsWith('</picture>\r\n')).toBe(true);
    expect(text.replace(/\r\n/g, '').includes('\n')).toBe(false);
  });

  it('leaves image syntax in code alone', () => {
    const md = '```md\n![no](a.png)\n```\n\n`![no](b.png)`\n\n![yes](c.png)\n';
    const { text } = wrapAll(md);
    expect(text).toContain('```md\n![no](a.png)\n```\n\n`![no](b.png)`\n\n<picture>');
  });

  it('refuses overlapping edits and reports edits that do not parse back', () => {
    const e = (start: number, end: number): Edit => ({
      start,
      end,
      text: 'x',
      kind: 'wrap',
      srcset: 'a',
    });
    expect(() => applyEdits('abcdef', [e(0, 3), e(2, 4)])).toThrow(OverlappingEditsError);
    expect(rewriteMarkdown('![a](a.png)', [e(0, 11)])).toMatchObject({
      text: '![a](a.png)',
      problems: expect.arrayContaining([
        expect.stringContaining('image references before rewriting'),
      ]),
    });
  });
});
