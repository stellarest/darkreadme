import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { createDarkTransform, DEFAULT_BG, DEFAULT_FG } from '../src/color/transform.js';
import { convertImage } from '../src/convert.js';
import { findImageReferences } from '../src/discover/markdown.js';
import { resolveSource } from '../src/discover/resolve.js';
import { OutsideRepositoryError, resolveWriteTarget, writeFileAtomic } from '../src/write/fs.js';
import { execute } from '../src/write/index.js';
import { MANIFEST_FILE, parseManifest } from '../src/write/manifest.js';
import { FIXTURES } from './helpers.js';

const temp: string[] = [];
afterAll(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});

/** A throwaway repository: `files` maps paths to fixture names (`@name`) or text. */
function makeRepo(files: Record<string, string>): string {
  const repo = mkdtempSync(join(tmpdir(), 'darkreadme-write-'));
  temp.push(repo);
  mkdirSync(join(repo, '.git'));
  for (const [path, content] of Object.entries(files)) {
    const target = join(repo, path);
    mkdirSync(dirname(target), { recursive: true });
    if (content.startsWith('@')) copyFileSync(join(FIXTURES, content.slice(1)), target);
    else writeFileSync(target, content);
  }
  return repo;
}

async function cli(repo: string, ...args: string[]) {
  let out = '';
  let err = '';
  const code = await main(args, {
    cwd: repo,
    stdout: (t) => (out += t),
    stderr: (t) => (err += t),
  });
  return { code, out, err };
}

/** Every file below `dir` (except .git) with the SHA-256 of its bytes. */
function snapshot(dir: string, out = new Map<string, string>(), prefix = ''): Map<string, string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    const rel = prefix + entry.name;
    if (entry.isDirectory()) snapshot(join(dir, entry.name), out, `${rel}/`);
    else
      out.set(
        rel,
        createHash('sha256')
          .update(readFileSync(join(dir, entry.name)))
          .digest('hex'),
      );
  }
  return out;
}

const read = (repo: string, path: string) => readFileSync(join(repo, path), 'utf8');
const manifestOf = (repo: string) => parseManifest(read(repo, MANIFEST_FILE)).variants;

const README = `# Demo

Intro text with *emphasis* and a [link](https://example.com).

![Flow](docs/flow.png "The flow")
![Chart][chart]

| Name | Picture |
| ---- | ------- |
| flow | [![x](docs/flow.png)](docs/flow.png) |

- item <img src="docs/lines.png" width="120" alt="Lines">
> ![Photo](docs/photo.jpg)

\`\`\`md
![In code](docs/flow.png)
\`\`\`

    ![Indented code](docs/flow.png)

Inline \`![code](docs/flow.png)\` stays.

<!-- darkreadme-ignore -->
![Ignored](docs/ignored.png)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/hand-dark.png">
  <img src="docs/hand.png" alt="Hand-made">
</picture>

[chart]: docs/chart.png
`;

const STANDARD = {
  'README.md': README,
  'docs/flow.png': '@flowchart-white.png',
  'docs/chart.png': '@chart-series.png',
  'docs/lines.png': '@lines-blue.png',
  'docs/photo.jpg': '@photo.jpg',
  'docs/ignored.png': '@diagram-palette.png',
  'docs/hand.png': '@flowchart-white.png',
  'docs/hand-dark.png': '@diagram-dark.png',
};

describe('--write', () => {
  it('is idempotent: a second run changes no byte', async () => {
    const repo = makeRepo(STANDARD);
    const first = await cli(repo, '--write');
    expect(first.code).toBe(0);
    expect(first.out).toContain('Wrote 3 dark variants, rewrote 1 Markdown file');
    const after = snapshot(repo);
    for (const name of ['flow', 'chart', 'lines'])
      expect(after.has(`docs/${name}.dark.png`)).toBe(true);
    expect(after.has('docs/photo.dark.jpg')).toBe(false);
    expect(after.has('docs/ignored.dark.png')).toBe(false);
    expect([...manifestOf(repo).keys()]).toEqual([
      'docs/chart.dark.png',
      'docs/flow.dark.png',
      'docs/lines.dark.png',
    ]);

    const second = await cli(repo, '--write');
    expect(second.code).toBe(0);
    expect(second.out).toContain('Nothing to write');
    expect(snapshot(repo)).toEqual(after);
  });

  it('changes only the bytes of the rewritten references', async () => {
    const repo = makeRepo(STANDARD);
    const plan = JSON.parse((await cli(repo, '--json')).out);
    const edits = plan.changes.markdown[0].edits as { start: number; end: number }[];
    expect(edits).toHaveLength(4);
    await cli(repo, '--write');
    const after = read(repo, 'README.md');
    // Every byte outside the edited ranges is unchanged and in the same order.
    let at = 0;
    let rest = after;
    for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
      const keep = README.slice(at, edit.start);
      expect(rest.startsWith(keep)).toBe(true);
      rest = rest.slice(keep.length);
      const close = rest.indexOf('</picture>') + '</picture>'.length;
      expect(rest.slice(0, close)).toMatch(
        /^<picture><source media="\(prefers-color-scheme: dark\)" srcset="[^"]+">.*<\/picture>$/,
      );
      rest = rest.slice(close);
      at = edit.end;
    }
    expect(rest).toBe(README.slice(at));
  });

  it('round-trips: every reference is now a <picture> with the dark source and the original image', async () => {
    const repo = makeRepo(STANDARD);
    const before = findImageReferences(README);
    await cli(repo, '--write');
    const text = read(repo, 'README.md');
    const after = findImageReferences(text);
    expect(after).toHaveLength(before.length);
    const wrapped = after.filter((r) => r.compactPicture);
    expect(wrapped).toHaveLength(4);
    for (const ref of wrapped) {
      const dark = resolveSource(ref.compactPicture!.srcset, join(repo, 'README.md'), repo);
      expect(dark.type).toBe('local');
      const light = resolveSource(ref.src, join(repo, 'README.md'), repo);
      expect(light.type).toBe('local');
      if (dark.type === 'local' && light.type === 'local')
        expect(dark.path).toBe(light.path.replace(/\.png$/, '.dark.png'));
    }
    expect(text).toContain(
      '<picture><source media="(prefers-color-scheme: dark)" srcset="docs/flow.dark.png"><img src="docs/flow.png" alt="Flow" title="The flow"></picture>',
    );
    expect(text).toContain(
      '- item <picture><source media="(prefers-color-scheme: dark)" srcset="docs/lines.dark.png"><img src="docs/lines.png" width="120" alt="Lines"></picture>',
    );
    expect(text).toContain('[chart]: docs/chart.png\n');
  });

  it('leaves code, ignored images, photos and hand-written <picture> alone', async () => {
    const repo = makeRepo(STANDARD);
    await cli(repo, '--write');
    const text = read(repo, 'README.md');
    for (const untouched of [
      '```md\n![In code](docs/flow.png)\n```',
      '    ![Indented code](docs/flow.png)',
      'Inline `![code](docs/flow.png)` stays.',
      '<!-- darkreadme-ignore -->\n![Ignored](docs/ignored.png)',
      '> ![Photo](docs/photo.jpg)',
      '<picture>\n  <source media="(prefers-color-scheme: dark)" srcset="docs/hand-dark.png">\n  <img src="docs/hand.png" alt="Hand-made">\n</picture>',
    ])
      expect(text).toContain(untouched);
  });

  it('regenerates only the variant whose source changed', async () => {
    const repo = makeRepo(STANDARD);
    await cli(repo, '--write');
    const before = snapshot(repo);
    const recordBefore = manifestOf(repo);
    copyFileSync(join(FIXTURES, 'diagram-palette.png'), join(repo, 'docs', 'chart.png'));

    const dry = await cli(repo);
    expect(dry.out).toMatch(
      /generate\s+docs\/chart\.dark\.png\s+\(stale: the source image changed\)/,
    );
    expect((await cli(repo, '--check')).code).toBe(1);

    const { code, out } = await cli(repo, '--write');
    expect(code).toBe(0);
    expect(out).toContain('Wrote 1 dark variant, rewrote 0 Markdown files');
    const after = snapshot(repo);
    const changed = [...after.keys()].filter((k) => after.get(k) !== before.get(k)).sort();
    expect(changed).toEqual([MANIFEST_FILE, 'docs/chart.dark.png', 'docs/chart.png']);
    const recordAfter = manifestOf(repo);
    expect(recordAfter.get('docs/flow.dark.png')).toEqual(recordBefore.get('docs/flow.dark.png'));
    expect(recordAfter.get('docs/chart.dark.png')?.sourceSha256).not.toBe(
      recordBefore.get('docs/chart.dark.png')?.sourceSha256,
    );
    expect((await cli(repo, '--check')).code).toBe(0);
  });

  it('adopts an author-made name.dark.ext and never overwrites it', async () => {
    const repo = makeRepo({
      'README.md': '![Flow](docs/flow.png)\n',
      'docs/flow.png': '@flowchart-white.png',
      'docs/flow.dark.png': '@diagram-dark.png',
    });
    const before = readFileSync(join(repo, 'docs', 'flow.dark.png'));
    const { code, out } = await cli(repo, '--write');
    expect(code).toBe(0);
    expect(out).toMatch(/skip\s+adopted/);
    expect(readFileSync(join(repo, 'docs', 'flow.dark.png'))).toEqual(before);
    expect(existsSync(join(repo, MANIFEST_FILE))).toBe(false);
    expect(read(repo, 'README.md')).toBe(
      '<picture><source media="(prefers-color-scheme: dark)" srcset="docs/flow.dark.png"><img src="docs/flow.png" alt="Flow"></picture>\n',
    );
    const again = snapshot(repo);
    await cli(repo, '--write');
    expect(snapshot(repo)).toEqual(again);
  });

  it('adopts other author-made names and keeps the URL query', async () => {
    const repo = makeRepo({
      'README.md': '<img src="docs/logo-light.png?raw=true" width="100">\n',
      'docs/logo-light.png': '@flowchart-white.png',
      'docs/logo-dark.png': '@diagram-dark.png',
    });
    await cli(repo, '--write');
    expect(read(repo, 'README.md')).toBe(
      // the <img> begins an HTML block, so <picture> stands alone on its line
      '<picture>\n<source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.png?raw=true"><img src="docs/logo-light.png?raw=true" width="100"></picture>\n',
    );
  });

  it('does not overwrite a name.dark.ext it did not make even when it looks light', async () => {
    const repo = makeRepo({
      'README.md': '![Flow](docs/flow.png)\n',
      'docs/flow.png': '@flowchart-white.png',
      'docs/flow.dark.png': '@chart-series.png', // light: not adoptable
    });
    const before = snapshot(repo);
    const { code, out } = await cli(repo, '--write');
    expect(code).toBe(0);
    expect(out).toContain('docs/flow.dark.png exists and was not made by darkreadme');
    expect(snapshot(repo)).toEqual(before);
    expect((await cli(repo, '--check')).code).toBe(0);
  });

  it('leaves a variant alone that was edited after it was generated', async () => {
    const repo = makeRepo({
      'README.md': '![Flow](docs/flow.png)\n',
      'docs/flow.png': '@flowchart-white.png',
    });
    await cli(repo, '--write');
    copyFileSync(join(FIXTURES, 'diagram-dark.png'), join(repo, 'docs', 'flow.dark.png'));
    copyFileSync(join(FIXTURES, 'chart-series.png'), join(repo, 'docs', 'flow.png'));
    const before = snapshot(repo);
    const { code, out } = await cli(repo, '--write', '--refresh');
    expect(code).toBe(0);
    expect(out).toMatch(/keep\s+docs\/flow\.dark\.png\s+\(edited after darkreadme wrote it/);
    expect(snapshot(repo)).toEqual(before);
  });

  it('regenerates a recorded variant that was deleted', async () => {
    const repo = makeRepo({
      'README.md': '![Flow](docs/flow.png)\n',
      'docs/flow.png': '@flowchart-white.png',
    });
    await cli(repo, '--write');
    const before = snapshot(repo);
    unlinkSync(join(repo, 'docs', 'flow.dark.png'));
    expect((await cli(repo, '--check')).out).toContain('dark variant recorded but missing');
    await cli(repo, '--write');
    expect(snapshot(repo)).toEqual(before);
  });

  it('preserves CRLF, the byte order mark, the missing final newline and permissions', async () => {
    const text = '﻿# T\r\n\r\nSee ![Flow](docs/flow.png) here.\r\n\r\n<img src="docs/flow.png">';
    const repo = makeRepo({ 'README.md': text, 'docs/flow.png': '@flowchart-white.png' });
    if (process.platform !== 'win32') chmodSync(join(repo, 'README.md'), 0o640);
    await cli(repo, '--write');
    const after = read(repo, 'README.md');
    expect(after.startsWith('﻿# T\r\n\r\nSee <picture>')).toBe(true);
    expect(after.endsWith('</picture>')).toBe(true);
    // one more line: the last <img> begins an HTML block, so <picture> gets a line of its own
    expect(after.split('\r\n')).toHaveLength(text.split('\r\n').length + 1);
    expect(after).toContain('\r\n<picture>\r\n<source ');
    expect(after.replace(/\r\n/g, '')).not.toContain('\n');
    if (process.platform !== 'win32')
      expect(statSync(join(repo, 'README.md')).mode & 0o777).toBe(0o640);
    // no temporary files left behind
    expect(readdirSync(repo).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('handles spaces, commas and Korean in paths, and stays idempotent', async () => {
    const repo = makeRepo({
      'README.md':
        '![a](<docs/my chart, v2.png>) ![b](그림/구조도.png) <img src="docs/my%20chart,%20v2.png">\n',
      'docs/my chart, v2.png': '@chart-series.png',
      '그림/구조도.png': '@flowchart-white.png',
    });
    const { code } = await cli(repo, '--write');
    expect(code).toBe(0);
    expect(existsSync(join(repo, 'docs', 'my chart, v2.dark.png'))).toBe(true);
    expect(existsSync(join(repo, '그림', '구조도.dark.png'))).toBe(true);
    const text = read(repo, 'README.md');
    expect(text).toContain('srcset="docs/my%20chart%2C%20v2.dark.png"');
    expect(text).toContain('<img src="docs/my%20chart,%20v2.png" alt="a">');
    expect(text).toContain('srcset="%EA%B7%B8%EB%A6%BC/%EA%B5%AC%EC%A1%B0%EB%8F%84.dark.png"');
    expect(text).toContain(
      'srcset="docs/my%20chart%2C%20v2.dark.png"><img src="docs/my%20chart,%20v2.png"></picture>',
    );
    expect([...manifestOf(repo).keys()].sort()).toEqual(
      ['docs/my chart, v2.dark.png', '그림/구조도.dark.png'.normalize('NFC')].sort(),
    );
    const after = snapshot(repo);
    expect((await cli(repo, '--check')).code).toBe(0);
    await cli(repo, '--write');
    expect(snapshot(repo)).toEqual(after);
  });

  it('generates an image referenced from several Markdown files once', async () => {
    const repo = makeRepo({
      'README.md': '![Flow](docs/flow.png)\n',
      'docs/guide.md': '![Flow again](flow.png)\n![Root](/docs/flow.png)\n',
      'docs/flow.png': '@flowchart-white.png',
    });
    const { out } = await cli(repo, '--write', 'README.md', 'docs/guide.md');
    expect(out).toContain('Wrote 1 dark variant, rewrote 2 Markdown files');
    expect(read(repo, 'docs/guide.md')).toBe(
      '<picture><source media="(prefers-color-scheme: dark)" srcset="flow.dark.png"><img src="flow.png" alt="Flow again"></picture>\n' +
        '<picture><source media="(prefers-color-scheme: dark)" srcset="/docs/flow.dark.png"><img src="/docs/flow.png" alt="Root"></picture>\n',
    );
    expect([...manifestOf(repo).keys()]).toEqual(['docs/flow.dark.png']);
  });

  it('keeps an <img> that begins an HTML block inside an HTML block, idempotently', async () => {
    const repo = makeRepo({
      'README.md':
        '<img src="docs/flow.png" width="70%" />\n*stays raw*\n\n> <img src="docs/flow.png">\n',
      'docs/flow.png': '@flowchart-white.png',
    });
    await cli(repo, '--write');
    expect(read(repo, 'README.md')).toBe(
      '<picture>\n<source media="(prefers-color-scheme: dark)" srcset="docs/flow.dark.png"><img src="docs/flow.png" width="70%" /></picture>\n*stays raw*\n\n' +
        '> <picture>\n> <source media="(prefers-color-scheme: dark)" srcset="docs/flow.dark.png"><img src="docs/flow.png"></picture>\n',
    );
    const after = snapshot(repo);
    expect((await cli(repo, '--check')).code).toBe(0);
    await cli(repo, '--write');
    expect(snapshot(repo)).toEqual(after);
  });

  it('wraps nothing inside a <picture> it did not write', async () => {
    const md =
      '<picture>\n  <source type="image/webp" srcset="docs/flow.webp">\n  <img src="docs/flow.png">\n</picture>\n';
    const repo = makeRepo({ 'README.md': md, 'docs/flow.png': '@flowchart-white.png' });
    const before = snapshot(repo);
    const { out } = await cli(repo, '--write');
    expect(out).toMatch(
      /skip\s+unsupported\s+1\.00\s+docs\/flow\.png\s+\(inside a <picture> element\)/,
    );
    expect(snapshot(repo)).toEqual(before);
  });

  it('switches its own <picture> to an author-made variant added later, keeping its own file', async () => {
    const repo = makeRepo({
      'README.md': '![Flow](docs/flow.png)\n',
      'docs/flow.png': '@flowchart-white.png',
    });
    await cli(repo, '--write');
    copyFileSync(join(FIXTURES, 'diagram-dark.png'), join(repo, 'docs', 'flow-dark.png'));
    const { out } = await cli(repo, '--write');
    expect(out).toContain('1 srcset to update');
    expect(out).toContain(
      'Recorded variants no Markdown file refers to (kept, not deleted):\n  docs/flow.dark.png',
    );
    expect(read(repo, 'README.md')).toBe(
      '<picture><source media="(prefers-color-scheme: dark)" srcset="docs/flow-dark.png"><img src="docs/flow.png" alt="Flow"></picture>\n',
    );
    expect(existsSync(join(repo, 'docs', 'flow.dark.png'))).toBe(true);
  });

  it('reports recorded variants that are no longer referenced and does not delete them', async () => {
    const repo = makeRepo({
      'README.md': '![Flow](docs/flow.png)\n![Chart](docs/chart.png)\n',
      'docs/flow.png': '@flowchart-white.png',
      'docs/chart.png': '@chart-series.png',
    });
    await cli(repo, '--write');
    writeFileSync(join(repo, 'README.md'), read(repo, 'README.md').split('\n')[0] + '\n');
    const before = snapshot(repo);
    const { out } = await cli(repo, '--write');
    expect(out).toContain(
      'Recorded variants no Markdown file refers to (kept, not deleted):\n  docs/chart.dark.png',
    );
    expect(snapshot(repo)).toEqual(before);
  });

  it('drops a record entry whose variant is gone and that nothing refers to', async () => {
    const repo = makeRepo({
      'README.md': '![Flow](docs/flow.png)\n![Chart](docs/chart.png)\n',
      'docs/flow.png': '@flowchart-white.png',
      'docs/chart.png': '@chart-series.png',
    });
    await cli(repo, '--write');
    expect([...manifestOf(repo).keys()]).toEqual(['docs/chart.dark.png', 'docs/flow.dark.png']);
    // The author takes the chart back: reference, image and variant.
    writeFileSync(join(repo, 'README.md'), read(repo, 'README.md').split('\n')[0] + '\n');
    unlinkSync(join(repo, 'docs/chart.png'));
    unlinkSync(join(repo, 'docs/chart.dark.png'));

    // The dry run and --check say so and change nothing; --check still passes.
    const before = snapshot(repo);
    const dry = await cli(repo);
    expect(dry.out).toContain(
      'Recorded variants that are gone and that no Markdown file refers to (--write drops them from the record):\n  docs/chart.dark.png',
    );
    expect((await cli(repo, '--check')).code).toBe(0);
    expect(snapshot(repo)).toEqual(before);

    const written = await cli(repo, '--write');
    expect(written.code).toBe(0);
    expect(written.out).toContain(
      'Dropped from the record (the file is gone and no Markdown file refers to it):\n  docs/chart.dark.png',
    );
    expect(written.out).toContain(`updated ${MANIFEST_FILE}`);
    expect([...manifestOf(repo).keys()]).toEqual(['docs/flow.dark.png']);
    // Nothing else changed, and the next run has nothing to do.
    const after = snapshot(repo);
    expect([...after.keys()].filter((k) => after.get(k) !== before.get(k))).toEqual([
      MANIFEST_FILE,
    ]);
    const again = await cli(repo, '--write');
    expect(again.out).toContain('Nothing to write');
    expect(again.out).not.toContain('Dropped');
    expect(snapshot(repo)).toEqual(after);
  });

  it('keeps the record entry of a missing variant that is still referenced, and regenerates it', async () => {
    const repo = makeRepo({
      'README.md': '![Flow](docs/flow.png)\n',
      'docs/flow.png': '@flowchart-white.png',
    });
    await cli(repo, '--write');
    const before = snapshot(repo);
    unlinkSync(join(repo, 'docs/flow.dark.png'));
    const { out } = await cli(repo, '--write');
    expect(out).not.toContain('Dropped');
    expect(snapshot(repo)).toEqual(before);
  });

  it('regenerates for other colors, but not for another engine version without --refresh', async () => {
    const repo = makeRepo({
      'README.md': '![Flow](docs/flow.png)\n',
      'docs/flow.png': '@flowchart-white.png',
    });
    await cli(repo, '--write');
    const manifestPath = join(repo, MANIFEST_FILE);
    writeFileSync(
      manifestPath,
      readFileSync(manifestPath, 'utf8').replace('raster-selective-6', 'raster-selective-5'),
    );
    const before = snapshot(repo);
    expect((await cli(repo, '--check')).code).toBe(0);
    await cli(repo, '--write');
    expect(snapshot(repo)).toEqual(before);

    const refreshed = await cli(repo, '--write', '--refresh');
    expect(refreshed.out).toMatch(/generate\s+docs\/flow\.dark\.png\s+\(--refresh\)/);
    expect(manifestOf(repo).get('docs/flow.dark.png')?.engine).toBe('raster-selective-6');

    const black = await cli(repo, '--write', '--bg', '#000000');
    expect(black.out).toMatch(/generate\s+docs\/flow\.dark\.png\s+\(stale: other --bg\/--fg\)/);
    expect(manifestOf(repo).get('docs/flow.dark.png')?.settings).toEqual({
      bg: '#000000',
      fg: '#f0f6fc',
    });
    expect((await cli(repo, '--check')).code).toBe(1);
    expect((await cli(repo, '--check', '--bg', '#000')).code).toBe(0);
  });

  it('converts an SVG and records the SVG engine', async () => {
    const repo = makeRepo({ 'README.md': '![d](d.svg)\n', 'd.svg': '@svg-attributes.svg' });
    await cli(repo, '--write');
    expect(read(repo, 'd.dark.svg')).toContain('<svg');
    expect(manifestOf(repo).get('d.dark.svg')?.engine).toBe('svg-selective-4');
  });

  it('refuses to work with a generation record it cannot read', async () => {
    const repo = makeRepo({
      'README.md': '![Flow](docs/flow.png)\n',
      'docs/flow.png': '@flowchart-white.png',
      [MANIFEST_FILE]: '{ not json',
    });
    const before = snapshot(repo);
    const { code, err } = await cli(repo, '--write');
    expect(code).toBe(2);
    expect(err).toContain('not valid JSON');
    expect(snapshot(repo)).toEqual(before);
  });
});

describe('--check, --no-rewrite and the dry run', () => {
  it('the dry run shows what --write will do and changes nothing', async () => {
    const repo = makeRepo(STANDARD);
    const before = snapshot(repo);
    const { code, out } = await cli(repo);
    expect(code).toBe(0);
    expect(out).toContain('(dry run: nothing is written)');
    expect(out).toMatch(/generate\s+docs\/flow\.dark\.png\s+\(new\)/);
    expect(out).toContain('README.md: 4 references to <picture> (lines 5, 6, 10, 12)');
    expect(out).toContain('--write would generate 3 dark variants and rewrite 1 Markdown file.');
    expect(snapshot(repo)).toEqual(before);
    const json = JSON.parse((await cli(repo, '--json')).out);
    expect(json.mode).toBe('dry-run');
    expect(json.changes.variants.map((v: { variant: string }) => v.variant)).toEqual([
      'docs/flow.dark.png',
      'docs/chart.dark.png',
      'docs/lines.dark.png',
    ]);
    expect(snapshot(repo)).toEqual(before);
  });

  it('--check exits 1 with the list of what is out of date, and changes nothing', async () => {
    const repo = makeRepo(STANDARD);
    const before = snapshot(repo);
    const { code, out } = await cli(repo, '--check');
    expect(code).toBe(1);
    expect(out).toContain('docs/flow.dark.png: no dark variant yet');
    expect(out).toContain('README.md:5: reference to docs/flow.png not up to date');
    expect(out).toContain('7 changes pending');
    expect(snapshot(repo)).toEqual(before);
    await cli(repo, '--write');
    const clean = await cli(repo, '--check');
    expect(clean.code).toBe(0);
    expect(clean.out).toContain('Up to date.');
  });

  it('--no-rewrite writes variants and the record only', async () => {
    const repo = makeRepo(STANDARD);
    const { code } = await cli(repo, '--write', '--no-rewrite');
    expect(code).toBe(0);
    expect(read(repo, 'README.md')).toBe(README);
    expect(existsSync(join(repo, 'docs', 'flow.dark.png'))).toBe(true);
    expect(manifestOf(repo).size).toBe(3);
    expect((await cli(repo, '--check')).code).toBe(1); // references are not rewritten
    expect((await cli(repo, '--check', '--no-rewrite')).code).toBe(0);
  });
});

describe('no image is converted twice', () => {
  const FLOW = { 'README.md': '![Flow](docs/flow.png)\n', 'docs/flow.png': '@flowchart-white.png' };
  const UNCHANGED = 'unchanged since its dark variant was generated';
  const run = (repo: string, mode: 'dry-run' | 'check' | 'write', include: string[] = []) =>
    execute({
      cwd: repo,
      paths: [],
      include,
      exclude: [],
      mode,
      rewrite: true,
      refresh: false,
      colors: { bg: DEFAULT_BG, fg: DEFAULT_FG },
      toolVersion: '0.0.0-test',
    });

  it('--write takes the variant the classification made: the same bytes as a conversion', async () => {
    const repo = makeRepo({
      ...FLOW,
      'd.svg': '@svg-attributes.svg',
      'README.md': '![Flow](docs/flow.png) ![d](d.svg)\n',
    });
    const first = await run(repo, 'write');
    expect(first.result?.generated).toEqual(['docs/flow.dark.png', 'd.dark.svg']);
    for (const [source, variant] of [
      ['docs/flow.png', 'docs/flow.dark.png'],
      ['d.svg', 'd.dark.svg'],
    ] as const) {
      const converted = await convertImage(readFileSync(join(repo, source)), createDarkTransform());
      expect(readFileSync(join(repo, variant)).equals(converted.data)).toBe(true);
    }
    // The decision is recorded with the variant.
    const record = manifestOf(repo).get('docs/flow.dark.png');
    expect(record?.classified?.reason).toBe('light-background');
    expect(record?.classified?.confidence).toBe(first.report.images[0]?.confidence);
    expect(manifestOf(repo).get('d.dark.svg')?.classified?.reason).toBe('light-background');
  });

  it('an image whose source and variant match the record is not classified again', async () => {
    const repo = makeRepo(FLOW);
    const first = await run(repo, 'write');
    const image = first.report.images[0]!;
    expect(image.metrics).toBeDefined();
    expect(image.detail).not.toBe(UNCHANGED);
    for (const mode of ['dry-run', 'check', 'write'] as const) {
      const before = snapshot(repo);
      const again = await run(repo, mode);
      const known = again.report.images[0]!;
      // The same answer, read from the record: no pixel was measured.
      expect([known.decision, known.reason, known.confidence]).toEqual([
        'convert',
        image.reason,
        image.confidence,
      ]);
      expect([known.kind, known.format]).toEqual(['raster', 'png']);
      expect(known.detail).toBe(UNCHANGED);
      expect(known.metrics).toBeUndefined();
      expect(again.pending).toEqual([]);
      expect(snapshot(repo)).toEqual(before);
    }
  });

  it('classifies again when the source, the variant or the engine is not the recorded one', async () => {
    const repo = makeRepo({ ...FLOW, 'docs/other.png': '@lines-blue.png' });
    await run(repo, 'write');
    const manifestPath = join(repo, MANIFEST_FILE);
    const recorded = readFileSync(manifestPath, 'utf8');
    const variant = readFileSync(join(repo, 'docs/flow.dark.png'));
    const fresh = async () => (await run(repo, 'dry-run')).report.images[0]!;
    expect((await fresh()).detail).toBe(UNCHANGED);

    // Another engine version.
    writeFileSync(manifestPath, recorded.replace(/raster-selective-\d+/, 'raster-selective-0'));
    expect((await fresh()).metrics).toBeDefined();
    writeFileSync(manifestPath, recorded);

    // A record without the decision (written by an earlier version).
    writeFileSync(manifestPath, recorded.replace(/,\s*"classified": \{[^}]*\}/, ''));
    expect(readFileSync(manifestPath, 'utf8')).not.toContain('classified');
    expect((await fresh()).metrics).toBeDefined();
    expect((await run(repo, 'check')).pending).toEqual([]);
    writeFileSync(manifestPath, recorded);

    // The variant was edited by hand.
    writeFileSync(join(repo, 'docs/flow.dark.png'), readFileSync(join(repo, 'docs/other.png')));
    expect((await fresh()).metrics).toBeDefined();
    writeFileSync(join(repo, 'docs/flow.dark.png'), variant);
    expect((await fresh()).detail).toBe(UNCHANGED);

    // The source changed.
    copyFileSync(join(repo, 'docs/other.png'), join(repo, 'docs/flow.png'));
    const changed = await run(repo, 'check');
    expect(changed.report.images[0]!.metrics).toBeDefined();
    expect(changed.pending).toEqual([
      'docs/flow.dark.png: dark variant is stale: the source image changed',
    ]);
  });

  describe('an image that an earlier version converted and this version skips', () => {
    const KEPT =
      'No longer converted; <picture> and dark variant are left as they are (to show the original image again, remove them by hand):';
    /**
     * A repository as darkreadme 0.1.0 left it: a dark terminal window with a
     * shadow margin, converted as `dark-on-transparent` by the engine of that
     * version.
     */
    async function upgraded(rewrite: boolean): Promise<string> {
      const repo = makeRepo({
        'README.md': '# Tool\n\n![Terminal](docs/term.png)\n',
        'docs/term.png': '@window-dark-shadow.png',
      });
      // This version would not convert the image: force it, then make the
      // record say what the old version recorded.
      const args = ['--write', '--include', 'docs/term.png'];
      expect((await cli(repo, ...args, ...(rewrite ? [] : ['--no-rewrite']))).code).toBe(0);
      const manifestPath = join(repo, MANIFEST_FILE);
      const record = JSON.parse(readFileSync(manifestPath, 'utf8'));
      const entry = record.variants['docs/term.dark.png'];
      expect(entry.classified.reason).toBe('forced');
      entry.tool = '0.1.0';
      entry.engine = 'raster-selective-5';
      entry.classified = { reason: 'dark-on-transparent', confidence: 0.76 };
      writeFileSync(manifestPath, JSON.stringify(record, null, 2) + '\n');
      return repo;
    }

    it('keeps the <picture>, the variant and the record, passes --check, and says so', async () => {
      const repo = await upgraded(true);
      expect(read(repo, 'README.md')).toContain(
        '<source media="(prefers-color-scheme: dark)" srcset="docs/term.dark.png">',
      );
      const before = snapshot(repo);
      expect([...before.keys()].sort()).toEqual([
        MANIFEST_FILE,
        'README.md',
        'docs/term.dark.png',
        'docs/term.png',
      ]);

      // The record is of another engine version: the image is classified again.
      const dry = await cli(repo);
      expect(dry.code).toBe(0);
      expect(dry.out).toMatch(/skip\s+already-dark\s+1\.00\s+docs\/term\.png/);
      expect(dry.out).toContain(`${KEPT}\n  README.md:3: docs/term.png (already-dark)`);
      expect(dry.out).not.toContain('generate');
      expect(dry.out).not.toContain('Recorded variants no Markdown file refers to');

      // Not a pending change: --check does not fail for it, now or later.
      const check = await cli(repo, '--check');
      expect(check.code).toBe(0);
      expect(check.out).toContain(`${KEPT}\n  README.md:3: docs/term.png (already-dark)`);
      expect((await run(repo, 'check')).pending).toEqual([]);

      // --write deletes nothing and puts no reference back.
      for (const extra of [[], ['--refresh']]) {
        const write = await cli(repo, '--write', ...extra);
        expect(write.code).toBe(0);
        expect(write.out).toContain(`${KEPT}\n  README.md:3: docs/term.png (already-dark)`);
        expect(snapshot(repo)).toEqual(before);
      }
      expect((await cli(repo, '--check')).code).toBe(0);
      expect(manifestOf(repo).get('docs/term.dark.png')?.engine).toBe('raster-selective-5');

      // The JSON report lists it as kept.
      const json = JSON.parse((await cli(repo, '--json')).out);
      expect(json.changes.kept).toEqual([
        { file: 'README.md', line: 3, image: 'docs/term.png', reason: 'already-dark' },
      ]);
      expect(json.changes.pending).toEqual([]);
    });

    it('lets the user undo it by hand: after that nothing is reported or written', async () => {
      const repo = await upgraded(true);
      writeFileSync(join(repo, 'README.md'), '# Tool\n\n![Terminal](docs/term.png)\n');
      unlinkSync(join(repo, 'docs/term.dark.png'));
      const check = await cli(repo, '--check');
      expect(check.code).toBe(0);
      expect(check.out).not.toContain('No longer converted');
      // --write drops the entry of the variant that is gone, and nothing else.
      const write = await cli(repo, '--write');
      expect(write.code).toBe(0);
      expect(write.out).toContain('Dropped from the record');
      expect(read(repo, 'README.md')).toBe('# Tool\n\n![Terminal](docs/term.png)\n');
      expect(existsSync(join(repo, 'docs/term.dark.png'))).toBe(false);
      expect(manifestOf(repo).size).toBe(0);
    });

    it('keeps a variant that was generated without rewriting the Markdown', async () => {
      const repo = await upgraded(false);
      expect(read(repo, 'README.md')).toBe('# Tool\n\n![Terminal](docs/term.png)\n');
      const before = snapshot(repo);
      const check = await cli(repo, '--check');
      expect(check.code).toBe(0);
      expect(check.out).toContain(
        'Recorded variants no Markdown file refers to (kept, not deleted):\n  docs/term.dark.png',
      );
      expect((await cli(repo, '--write')).code).toBe(0);
      expect(snapshot(repo)).toEqual(before);
    });
  });

  it("does not take a forced conversion for the classifier's own answer", async () => {
    const repo = makeRepo({
      'README.md': '![Photo](docs/photo.jpg)\n',
      'docs/photo.jpg': '@photo.jpg',
    });
    const forced = await run(repo, 'write', ['docs/photo.jpg']);
    expect(forced.result?.generated).toEqual(['docs/photo.dark.jpg']);
    expect(manifestOf(repo).get('docs/photo.dark.jpg')?.classified?.reason).toBe('forced');
    const plain = await run(repo, 'dry-run');
    expect([plain.report.images[0]!.decision, plain.report.images[0]!.reason]).toEqual([
      'skip',
      'photo',
    ]);
  });

  it('with other colors the variant is converted with those colors', async () => {
    const repo = makeRepo(FLOW);
    const { code } = await cli(repo, '--write', '--bg', '#000000');
    expect(code).toBe(0);
    const converted = await convertImage(
      readFileSync(join(repo, 'docs/flow.png')),
      createDarkTransform({ bg: [0, 0, 0] }),
    );
    expect(readFileSync(join(repo, 'docs/flow.dark.png')).equals(converted.data)).toBe(true);
  });
});

describe('safe writes', () => {
  it('never writes outside the repository, also through a symbolic link', async () => {
    const repo = makeRepo({ 'README.md': '' });
    const outside = mkdtempSync(join(tmpdir(), 'darkreadme-outside-'));
    temp.push(outside);
    expect(() => resolveWriteTarget(repo, join(outside, 'x.png'))).toThrow(OutsideRepositoryError);
    expect(() => resolveWriteTarget(repo, join(repo, '..', 'x.png'))).toThrow(
      OutsideRepositoryError,
    );
    if (process.platform === 'win32') return;
    symlinkSync(outside, join(repo, 'linked'));
    await expect(writeFileAtomic(repo, join(repo, 'linked', 'x.png'), 'data')).rejects.toThrow(
      OutsideRepositoryError,
    );
    expect(readdirSync(outside)).toEqual([]);
  });

  it('skips an image in a directory that links out of the repository, in every mode', async () => {
    if (process.platform === 'win32') return;
    const outside = mkdtempSync(join(tmpdir(), 'darkreadme-outside-'));
    temp.push(outside);
    copyFileSync(join(FIXTURES, 'chart-series.png'), join(outside, 'chart.png'));
    const repo = makeRepo({
      'README.md': '![Flow](docs/flow.png)\n\n![Chart](linked/chart.png)\n',
      'docs/flow.png': '@flowchart-white.png',
    });
    symlinkSync(outside, join(repo, 'linked'));

    // The dry run says what --write will do: nothing for the linked image.
    const dry = await cli(repo);
    expect(dry.code).toBe(0);
    expect(dry.out).toMatch(
      /skip\s+unsupported\s+\S+\s+linked\/chart\.png\s+\(outside the repository\)/,
    );
    expect(dry.out).not.toContain('linked/chart.dark.png');
    expect(dry.out).toContain('--write would generate 1 dark variant and rewrite 1 Markdown file.');

    const written = await cli(repo, '--write');
    expect(written.code).toBe(0);
    expect(written.out).not.toContain('Errors:');
    expect(written.out).toContain('1 reference to <picture> (line 1)');
    expect(readdirSync(outside)).toEqual(['chart.png']);
    expect(read(repo, 'README.md')).toContain('![Chart](linked/chart.png)');
    expect(existsSync(join(repo, 'docs/flow.dark.png'))).toBe(true);

    // And --check agrees: nothing is left to do.
    const checked = await cli(repo, '--check');
    expect(checked.code).toBe(0);
    expect(checked.out).toContain('Up to date.');
  });

  it('after a failed write, reports the error and only what was really written', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const repo = makeRepo({
      'README.md': '![Flow](docs/flow.png)\n\n![Chart](locked/chart.png)\n',
      'docs/flow.png': '@flowchart-white.png',
      'locked/chart.png': '@chart-series.png',
    });
    chmodSync(join(repo, 'locked'), 0o555);
    try {
      const { code, out } = await cli(repo, '--write');
      expect(code).toBe(1);
      expect(out).toMatch(/Errors:\n {2}locked\/chart\.dark\.png: /);
      // Line 3 was planned but not rewritten: its variant could not be written.
      expect(out).toContain('1 reference to <picture> (line 1)');
      expect(out).not.toMatch(/lines 1, 3/);
      expect(out).toContain('Wrote 1 dark variant, rewrote 1 Markdown file');
      expect(read(repo, 'README.md')).toContain('![Chart](locked/chart.png)\n');
      expect(read(repo, 'README.md')).toContain('<picture>');
    } finally {
      chmodSync(join(repo, 'locked'), 0o755);
    }
  });

  it('does not say that everything is up to date when nothing could be written', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const repo = makeRepo({
      'README.md': '![Chart](locked/chart.png)\n',
      'locked/chart.png': '@chart-series.png',
    });
    chmodSync(join(repo, 'locked'), 0o555);
    try {
      const { code, out } = await cli(repo, '--write');
      expect(code).toBe(1);
      expect(out).toContain('Errors:');
      expect(out).not.toContain('up to date');
      // No list of rewritten references: none was rewritten.
      expect(out).not.toContain('to <picture>');
      expect(out).toContain('Nothing was written.');
      expect(read(repo, 'README.md')).toBe('![Chart](locked/chart.png)\n');
    } finally {
      chmodSync(join(repo, 'locked'), 0o755);
    }
  });

  it('writes through a symbolic link to a file inside the repository', async () => {
    if (process.platform === 'win32') return;
    const repo = makeRepo({ 'docs/README.md': 'old' });
    symlinkSync(join('docs', 'README.md'), join(repo, 'README.md'));
    await writeFileAtomic(repo, join(repo, 'README.md'), 'new');
    expect(read(repo, 'docs/README.md')).toBe('new');
    expect(statSync(join(repo, 'README.md')).isFile()).toBe(true);
  });
});
