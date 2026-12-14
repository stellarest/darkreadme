import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findImageReferences } from '../src/discover/markdown.js';
import { findDarkSibling, findRepositoryRoot, resolveSource } from '../src/discover/resolve.js';
import { globToRegExp, matchesAny } from '../src/glob.js';

const srcs = (md: string) => findImageReferences(md).map((r) => r.src);

describe('findImageReferences', () => {
  it('finds inline images with exact offsets, alt and title', () => {
    const md = 'Intro\n\nSee ![Arch *diagram*](docs/arch.png "The title") here.\n';
    const [ref] = findImageReferences(md);
    expect(ref).toMatchObject({
      kind: 'markdown',
      src: 'docs/arch.png',
      alt: 'Arch diagram',
      title: 'The title',
      line: 3,
      column: 5,
    });
    expect(md.slice(ref!.start, ref!.end)).toBe('![Arch *diagram*](docs/arch.png "The title")');
  });

  it('finds reference-style images in all three forms and points at the definition', () => {
    const md =
      '![full][logo] ![collapsed][] ![shortcut]\n\n[logo]: img/logo.png "Logo"\n[collapsed]: <img/c d.png>\n[shortcut]: img/s.png\n';
    const refs = findImageReferences(md);
    expect(refs.map((r) => [r.kind, r.src])).toEqual([
      ['markdown-reference', 'img/logo.png'],
      ['markdown-reference', 'img/c d.png'],
      ['markdown-reference', 'img/s.png'],
    ]);
    expect(md.slice(refs[0]!.start, refs[0]!.end)).toBe('![full][logo]');
    expect(md.slice(refs[0]!.definition!.start, refs[0]!.definition!.end)).toBe(
      '[logo]: img/logo.png "Logo"',
    );
    expect(refs[0]!.title).toBe('Logo');
  });

  it('finds images inside links, tables, lists and block quotes', () => {
    const md = [
      '[![badge](a.png)](https://example.com)',
      '',
      '| col | img |',
      '| --- | --- |',
      '| x | ![t](b.png) |',
      '',
      '- item ![l](c.png)',
      '',
      '> quote ![q](d.png)',
      '',
    ].join('\n');
    const refs = findImageReferences(md);
    expect(refs.map((r) => r.src)).toEqual(['a.png', 'b.png', 'c.png', 'd.png']);
    for (const r of refs) expect(md.slice(r.start, r.end)).toMatch(/^!\[.\w*\]\(\w\.png\)$/);
  });

  it('finds raw HTML <img> tags, block and inline, with exact offsets', () => {
    const md =
      '<p align="center">\n  <img src="logo.png" width="200" alt="Logo">\n</p>\n\nText <img alt=\'x\' src=\'inline.svg\'/> more.\n\n> <IMG SRC=quoted.png>\n';
    const refs = findImageReferences(md);
    expect(refs.map((r) => [r.kind, r.src, r.alt])).toEqual([
      ['html', 'logo.png', 'Logo'],
      ['html', 'inline.svg', 'x'],
      ['html', 'quoted.png', ''],
    ]);
    expect(md.slice(refs[0]!.start, refs[0]!.end)).toBe(
      '<img src="logo.png" width="200" alt="Logo">',
    );
    expect(md.slice(refs[1]!.start, refs[1]!.end)).toBe("<img alt='x' src='inline.svg'/>");
    expect(md.slice(refs[2]!.start, refs[2]!.end)).toBe('<IMG SRC=quoted.png>');
    expect(refs[0]!.line).toBe(2);
  });

  it('ignores images in fenced code, indented code and inline code', () => {
    const md = [
      '```md',
      '![fenced](no1.png)',
      '<img src="no2.png">',
      '```',
      '',
      '    ![indented](no3.png)',
      '',
      'Inline `![code](no4.png)` and `<img src="no5.png">`.',
      '',
      '~~~',
      '![tilde](no6.png)',
      '~~~',
      '',
      '![real](yes.png)',
    ].join('\n');
    expect(srcs(md)).toEqual(['yes.png']);
  });

  it('ignores images inside HTML comments', () => {
    expect(
      srcs('<!-- <img src="no.png"> -->\n\n<!-- ![no](no.png) -->\n\n![yes](yes.png)\n'),
    ).toEqual(['yes.png']);
  });

  it('decodes Markdown escapes and HTML entities in the URL', () => {
    expect(srcs('![a](a\\_b.png) <img src="x.png?a=1&amp;b=2">')).toEqual([
      'a_b.png',
      'x.png?a=1&b=2',
    ]);
  });

  it('handles spaces, parentheses and non-ASCII file names', () => {
    expect(
      srcs('![a](<my image (1).png>) ![b](my%20image.png) ![c](그림/구조도.png) ![d](a(b).png)'),
    ).toEqual(['my image (1).png', 'my%20image.png', '그림/구조도.png', 'a(b).png']);
  });

  it('flags images inside a <picture> with a prefers-color-scheme source', () => {
    const md = [
      '<picture>',
      '  <source media="(prefers-color-scheme: dark)" srcset="logo-dark.png">',
      '  <img src="logo.png" alt="Logo">',
      '</picture>',
      '',
      '<picture><source type="image/webp" srcset="photo.webp"><img src="photo.jpg"></picture>',
      '',
      'Inline <picture><source media="(prefers-color-scheme: dark)" srcset="d.png"><img src="inline.png"></picture> text and ![after](after.png).',
    ].join('\n');
    const refs = findImageReferences(md);
    expect(refs.map((r) => [r.src, r.inPicture, r.inThemedPicture])).toEqual([
      ['logo.png', true, true],
      ['photo.jpg', true, false],
      ['inline.png', true, true],
      ['after.png', false, false],
    ]);
  });

  it('honors <!-- darkreadme-ignore --> on the same line and on the nearest non-blank line before', () => {
    const md = [
      '<!-- darkreadme-ignore -->',
      '![before](a.png)',
      '',
      '![same](b.png) <!-- darkreadme-ignore -->',
      '',
      '![not](c.png)',
      '',
      '<!-- darkreadme-ignore -->',
      '',
      '![after a blank line](d.png)',
      '<!--darkreadme-ignore--><img src="e.png">',
      '',
      '<!-- darkreadme-ignore -->',
      '   ',
      '',
      '![after blank lines](f.png)',
      '',
      '<!-- darkreadme-ignore -->',
      '',
      'Some text.',
      '',
      '![text in between](g.png)',
    ].join('\n');
    expect(findImageReferences(md).map((r) => [r.src, r.ignored])).toEqual([
      ['a.png', true],
      ['b.png', true],
      // The comment on the line of b.png is for b.png: it does not reach
      // across the blank line.
      ['c.png', false],
      ['d.png', true],
      ['e.png', true],
      ['f.png', true],
      ['g.png', false],
    ]);
  });

  it('keeps a comment at the end of an image line to that line', () => {
    const md = [
      '![d](docs/d.png) <!-- darkreadme-ignore -->',
      '![c](docs/sub/c.png)',
      '<img src="e.png"> <!-- darkreadme-ignore --> <img src="f.png">',
      '![g](g.png)',
      'Text <!-- darkreadme-ignore -->',
      '![h](h.png)',
    ].join('\n');
    expect(findImageReferences(md).map((r) => [r.src, r.ignored])).toEqual([
      ['docs/d.png', true],
      // The line right after is not covered by the comment of the line before.
      ['docs/sub/c.png', false],
      ['e.png', true],
      ['f.png', true],
      ['g.png', false],
      // A comment on a line without an image still applies to the next line.
      ['h.png', true],
    ]);
  });

  it('applies the ignore comment as Prettier leaves it, also with CRLF', () => {
    const md =
      '# Title\r\n\r\n<!-- darkreadme-ignore -->\r\n\r\n![x](x.png)\r\n\r\n![y](y.png)\r\n';
    expect(findImageReferences(md).map((r) => [r.src, r.ignored])).toEqual([
      ['x.png', true],
      ['y.png', false],
    ]);
  });

  it('copes with CRLF line endings', () => {
    const md = 'a\r\n\r\n![x](x.png)\r\n';
    const [ref] = findImageReferences(md);
    expect(ref!.line).toBe(3);
    expect(md.slice(ref!.start, ref!.end)).toBe('![x](x.png)');
  });
});

describe('resolveSource / findDarkSibling', () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'darkreadme-test-'));
    mkdirSync(join(root, '.git'));
    mkdirSync(join(root, 'docs', 'img'), { recursive: true });
    mkdirSync(join(root, 'pkg', 'sub'), { recursive: true });
    for (const file of [
      'logo.png',
      'docs/arch.png',
      'docs/img/my image.png',
      'docs/img/100%.png',
      'docs/img/a#b.png',
      'docs/img/구조도.png',
      'docs/img/logo.svg',
      'docs/img/logo-dark.svg',
      'docs/img/banner_dark.png',
      'docs/img/banner.png',
      'docs/img/chart.png',
      'docs/img/chart.dark.png',
      'docs/img/hero-light.png',
      'docs/img/hero-dark.png',
      'docs/img/Title_Light.png',
      'docs/img/Title_Dark.png',
      'docs/img/lonely.png',
      'docs/img/lonely-dark.jpg',
      'pkg/sub/local.png',
    ]) {
      writeFileSync(join(root, file), 'x');
    }
    // A name stored on disk in NFD, as macOS tools often produce.
    writeFileSync(join(root, 'docs', 'img', '분해.png'.normalize('NFD')), 'x');
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const readme = () => join(root, 'README.md');
  const local = (src: string, md = readme()) => {
    const r = resolveSource(src, md, root);
    return r.type === 'local'
      ? r.path
          .slice(root.length + 1)
          .split('\\')
          .join('/')
      : r.type;
  };

  it('finds the repository root from a nested directory', () => {
    expect(findRepositoryRoot(join(root, 'pkg', 'sub'))).toBe(root);
  });

  it('resolves relative to the Markdown file', () => {
    expect(local('docs/arch.png')).toBe('docs/arch.png');
    expect(local('./docs/arch.png')).toBe('docs/arch.png');
    expect(local('local.png', join(root, 'pkg', 'sub', 'README.md'))).toBe('pkg/sub/local.png');
    expect(local('../../logo.png', join(root, 'pkg', 'sub', 'README.md'))).toBe('logo.png');
  });

  it('resolves a leading slash against the repository root', () => {
    expect(local('/docs/arch.png', join(root, 'pkg', 'sub', 'README.md'))).toBe('docs/arch.png');
  });

  it('strips query strings and fragments for the lookup', () => {
    expect(local('logo.png?raw=true')).toBe('logo.png');
    expect(local('logo.png#anchor')).toBe('logo.png');
    expect(local('docs/arch.png?raw=true#x')).toBe('docs/arch.png');
  });

  it('handles spaces, percent-encoding and literal percent signs', () => {
    expect(local('docs/img/my image.png')).toBe('docs/img/my image.png');
    expect(local('docs/img/my%20image.png')).toBe('docs/img/my image.png');
    expect(local('docs/img/100%25.png')).toBe('docs/img/100%.png');
    expect(local('docs/img/100%.png')).toBe('docs/img/100%.png');
    expect(local('docs/img/a%23b.png')).toBe('docs/img/a#b.png');
  });

  it('handles non-ASCII names, percent-encoded or not, in either normalization form', () => {
    expect(local('docs/img/구조도.png')).toBe('docs/img/구조도.png');
    expect(local(`docs/img/${encodeURIComponent('구조도')}.png`)).toBe('docs/img/구조도.png');
    expect(local('docs/img/분해.png'.normalize('NFC')).normalize('NFC')).toBe(
      'docs/img/분해.png'.normalize('NFC'),
    );
  });

  it('classifies everything that is not a local file', () => {
    expect(local('https://example.com/a.png')).toBe('remote');
    expect(local('http://example.com/a.png')).toBe('remote');
    expect(local('//example.com/a.png')).toBe('remote');
    expect(local('data:image/png;base64,AAAA')).toBe('data');
    expect(local('docs/nope.png')).toBe('missing');
    expect(local('docs')).toBe('missing');
    expect(local('../outside.png')).toBe('outside-root');
    expect(local('')).toBe('empty');
    expect(local('#gh-dark-mode-only')).toBe('empty');
  });

  it('says where a missing file would be', () => {
    const missing = resolveSource('docs/img/nope%20x.png?raw=true', readme(), root);
    expect(missing).toMatchObject({
      type: 'missing',
      path: join(root, 'docs', 'img', 'nope x.png'),
    });
  });

  it('recognizes GitHub theme fragments', () => {
    expect(resolveSource('logo.png#gh-dark-mode-only', readme(), root).themeFragment).toBe('dark');
    expect(resolveSource('logo.png#gh-light-mode-only', readme(), root).themeFragment).toBe(
      'light',
    );
    expect(
      resolveSource('https://x.test/a.png#gh-dark-mode-only', readme(), root).themeFragment,
    ).toBe('dark');
    expect(resolveSource('logo.png#other', readme(), root).themeFragment).toBeNull();
  });

  it('finds author-made dark variants next to an image', () => {
    const sibling = (name: string) => {
      const found = findDarkSibling(join(root, 'docs', 'img', name));
      return found ? found.slice(join(root, 'docs', 'img').length + 1) : null;
    };
    expect(sibling('logo.svg')).toBe('logo-dark.svg');
    expect(sibling('banner.png')).toBe('banner_dark.png');
    expect(sibling('chart.png')).toBe('chart.dark.png');
    expect(sibling('hero-light.png')).toBe('hero-dark.png');
    expect(sibling('Title_Light.png')).toBe('Title_Dark.png');
    expect(sibling('lonely.png')).toBeNull(); // different extension is not a clear variant
    expect(sibling('hero-dark.png')).toBeNull();
    expect(sibling('logo-dark.svg')).toBeNull();
  });
});

describe('glob', () => {
  const match = (pattern: string, path: string) => matchesAny(path, [globToRegExp(pattern)]);

  it('matches file names at any depth when the pattern has no slash', () => {
    expect(match('*.png', 'a.png')).toBe(true);
    expect(match('*.png', 'docs/img/a.png')).toBe(true);
    expect(match('*.png', 'docs/img/a.jpg')).toBe(false);
    expect(match('logo.svg', 'assets/logo.svg')).toBe(true);
  });

  it('anchors patterns with a slash and supports **, ?, classes and braces', () => {
    expect(match('docs/*.png', 'docs/a.png')).toBe(true);
    expect(match('docs/*.png', 'docs/img/a.png')).toBe(false);
    expect(match('docs/**/*.png', 'docs/a.png')).toBe(true);
    expect(match('docs/**/*.png', 'docs/x/y/a.png')).toBe(true);
    expect(match('docs/**', 'docs/x/y/a.png')).toBe(true);
    expect(match('img/shot-?.png', 'img/shot-1.png')).toBe(true);
    expect(match('img/shot-?.png', 'img/shot-10.png')).toBe(false);
    expect(match('img/[ab].png', 'img/a.png')).toBe(true);
    expect(match('img/[!ab].png', 'img/a.png')).toBe(false);
    expect(match('**/*.{png,jpg}', 'x/a.jpg')).toBe(true);
    expect(match('**/*.{png,jpg}', 'x/a.gif')).toBe(false);
    expect(match('./docs/a.png', 'docs/a.png')).toBe(true);
    expect(match('a+b (1).png', 'a+b (1).png')).toBe(true);
  });
});
