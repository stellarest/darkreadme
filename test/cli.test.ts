import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_PREVIEW_FILE, main } from '../src/cli.js';
import { collectMarkdownFiles, run } from '../src/run.js';
import { FIXTURES } from './helpers.js';

let repo: string;

const README = `# Demo

![Flow](docs/flowchart.png "Flow")
![Flow again](./docs/flowchart.png?raw=true)
<img src="docs/photo.jpg" width="300">
![Logo][logo]
![Vivid](docs/logo-vivid.png)
![Badge](https://img.shields.io/badge/build-passing-green.svg)
![Gone](docs/missing.png)
![Anim](docs/animated.gif)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/themed-dark.png">
  <img src="docs/themed.png">
</picture>

![Only dark](docs/only-dark.png#gh-dark-mode-only)

<!-- darkreadme-ignore -->
![Ignored](docs/ignored.png)

![Has variant](docs/chart.png)
![Named dark but light](docs/mark.png)
![SVG](<docs/한글 그림.svg>)
![Not an image: a bare space ends the URL](docs/한글 그림.svg)

\`\`\`md
![In code](docs/in-code.png)
\`\`\`

[logo]: docs/logo.png
`;

function snapshot(dir: string, out = new Map<string, string>(), prefix = ''): Map<string, string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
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

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'darkreadme-cli-'));
  mkdirSync(join(repo, '.git'));
  mkdirSync(join(repo, 'docs'));
  mkdirSync(join(repo, 'guide'));
  mkdirSync(join(repo, 'node_modules', 'pkg'), { recursive: true });
  const copy = (from: string, to: string) =>
    copyFileSync(join(FIXTURES, from), join(repo, 'docs', to));
  copy('flowchart-white.png', 'flowchart.png');
  copy('photo.jpg', 'photo.jpg');
  copy('logo-black-transparent.png', 'logo.png');
  copy('logo-vivid-transparent.png', 'logo-vivid.png');
  copy('animated.gif', 'animated.gif');
  copy('flowchart-white.png', 'themed.png');
  copy('diagram-dark.png', 'themed-dark.png');
  copy('diagram-dark.png', 'only-dark.png');
  copy('ui-light.png', 'ignored.png');
  copy('chart-series.png', 'chart.png');
  copy('diagram-dark.png', 'chart-dark.png');
  copy('logo-black-transparent.png', 'mark.png');
  copy('logo-black-transparent.png', 'mark-dark.png'); // dark-colored, not a dark-mode variant
  copy('svg-attributes.svg', '한글 그림.svg');
  writeFileSync(join(repo, 'README.md'), README);
  writeFileSync(
    join(repo, 'guide', 'intro.md'),
    '![Flow](../docs/flowchart.png)\n![Root](/docs/logo.png)\n',
  );
  writeFileSync(join(repo, 'node_modules', 'pkg', 'README.md'), '![x](x.png)\n');
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

const options = (patch: Partial<Parameters<typeof run>[0]> = {}) => ({
  cwd: repo,
  paths: [],
  include: [],
  exclude: [],
  ...patch,
});

describe('run (dry run)', () => {
  it('reports one entry per image with decision, reason and confidence', async () => {
    const report = await run(options());
    const table = Object.fromEntries(
      report.images.map((i) => [i.path, `${i.decision} ${i.reason}`]),
    );
    expect(table).toEqual({
      'docs/flowchart.png': 'convert light-background',
      'docs/photo.jpg': 'skip photo',
      'docs/logo.png': 'convert dark-on-transparent',
      'docs/logo-vivid.png': 'skip theme-neutral',
      'https://img.shields.io/badge/build-passing-green.svg': 'skip unsupported',
      'docs/missing.png': 'skip unsupported',
      'docs/animated.gif': 'skip unsupported',
      'docs/themed.png': 'skip already-themed',
      'docs/only-dark.png': 'skip already-themed',
      'docs/ignored.png': 'skip excluded',
      'docs/chart.png': 'skip adopted',
      'docs/mark.png': 'convert dark-on-transparent',
      'docs/한글 그림.svg': 'convert light-background',
    });
    const detail = (path: string) => report.images.find((i) => i.path === path)?.detail;
    expect(detail('https://img.shields.io/badge/build-passing-green.svg')).toBe('remote');
    expect(detail('docs/missing.png')).toBe('missing');
    expect(detail('docs/animated.gif')).toBe('animated');
    expect(detail('docs/mark.png')).toContain('not adopted');
    expect(report.images.find((i) => i.path === 'docs/chart.png')?.adopted).toBe(
      'docs/chart-dark.png',
    );
    expect(report.totals).toMatchObject({ images: 13, convert: 4, skip: 9 });
    for (const image of report.images) {
      expect(image.confidence).toBeGreaterThanOrEqual(0);
      expect(image.confidence).toBeLessThanOrEqual(1);
    }
  });

  it('counts an image referenced several times once, and keeps every reference', async () => {
    const report = await run(options());
    expect(report.images.find((i) => i.path === 'docs/flowchart.png')?.references).toBe(2);
    const refs = report.references.filter((r) => r.image === 'docs/flowchart.png');
    expect(refs.map((r) => [r.file, r.line, r.kind])).toEqual([
      ['README.md', 3, 'markdown'],
      ['README.md', 4, 'markdown'],
    ]);
    const readme = readFileSync(join(repo, 'README.md'), 'utf8');
    expect(readme.slice(refs[0]!.start, refs[0]!.end)).toBe('![Flow](docs/flowchart.png "Flow")');
    expect(report.references.some((r) => r.src.includes('in-code'))).toBe(false);
  });

  it('shares one classification across Markdown files and resolves /root paths', async () => {
    const report = await run(options({ paths: ['README.md', 'guide/intro.md'] }));
    expect(report.files).toEqual(['README.md', 'guide/intro.md']);
    expect(report.images.find((i) => i.path === 'docs/flowchart.png')?.references).toBe(3);
    expect(report.images.find((i) => i.path === 'docs/logo.png')?.references).toBe(2);
    expect(report.totals.images).toBe(13);
  });

  it('--exclude wins and --include forces only what the classifier judged', async () => {
    const report = await run(
      options({ exclude: ['docs/flow*.png'], include: ['*.jpg', '*.gif', 'docs/flowchart.png'] }),
    );
    const get = (path: string) => report.images.find((i) => i.path === path);
    expect(get('docs/flowchart.png')).toMatchObject({ decision: 'skip', reason: 'excluded' });
    expect(get('docs/photo.jpg')).toMatchObject({ decision: 'convert', reason: 'forced' });
    expect(get('docs/photo.jpg')?.detail).toContain('photo');
    // an animated image cannot be forced: there is nothing we could produce
    expect(get('docs/animated.gif')).toMatchObject({ decision: 'skip', reason: 'unsupported' });
  });
});

describe('collectMarkdownFiles', () => {
  it('defaults to README.md, expands directories and globs, skips node_modules', () => {
    const rel = (paths: string[]) =>
      collectMarkdownFiles(repo, paths).files.map((f) =>
        f
          .slice(repo.length + 1)
          .split('\\')
          .join('/'),
      );
    expect(rel([])).toEqual(['README.md']);
    expect(rel(['guide'])).toEqual(['guide/intro.md']);
    expect(rel(['**/*.md'])).toEqual(['README.md', 'guide/intro.md']);
    expect(rel(['.'])).toEqual(['README.md', 'guide/intro.md']);
    expect(collectMarkdownFiles(repo, ['nope/*.md'])).toEqual({
      files: [],
      unmatched: ['nope/*.md'],
    });
  });
});

describe('cli', () => {
  const invoke = async (args: string[], cwd = repo) => {
    let out = '';
    let err = '';
    const code = await main(args, { cwd, stdout: (t) => (out += t), stderr: (t) => (err += t) });
    return { code, out, err };
  };

  it('prints one line per image and totals, exits 0, and changes nothing', async () => {
    const before = snapshot(repo);
    const { code, out } = await invoke([]);
    expect(code).toBe(0);
    expect(out).toContain('dry run');
    expect(out).toMatch(
      /^convert\s+light-background\s+1\.00\s+docs\/flowchart\.png\s+\(2 references\)$/m,
    );
    expect(out).toMatch(/^skip\s+photo\s+[01]\.\d\d\s+docs\/photo\.jpg$/m);
    expect(out).toMatch(
      /^skip\s+adopted\s+1\.00\s+docs\/chart\.png\s+\(.*uses docs\/chart-dark\.png\)$/m,
    );
    expect(out).toMatch(/^13 images: 4 to convert, 9 skipped \(/m);
    expect(snapshot(repo)).toEqual(before);
  });

  it('--json emits a machine-readable report', async () => {
    const { code, out } = await invoke(['--json', '--bg', '#000', '--fg', 'white']);
    expect(code).toBe(0);
    const json = JSON.parse(out);
    expect(json.mode).toBe('dry-run');
    expect(json.settings).toEqual({ bg: '#000000', fg: '#ffffff' });
    expect(json.totals.images).toBe(13);
    const flow = json.images.find((i: { path: string }) => i.path === 'docs/flowchart.png');
    expect(flow).toMatchObject({
      decision: 'convert',
      reason: 'light-background',
      kind: 'raster',
      format: 'png',
    });
    expect(flow.metrics.borderLightShare).toBe(1);
    expect(flow.absolutePath).toBeUndefined();
    expect(json.references.length).toBeGreaterThan(13);
  });

  it('--preview writes a self-contained HTML page and nothing else', async () => {
    const before = snapshot(repo);
    const { code, err } = await invoke(['--preview']);
    expect(code).toBe(0);
    const file = join(repo, DEFAULT_PREVIEW_FILE);
    expect(err).toContain(file);
    const html = readFileSync(file, 'utf8');
    expect(html).toContain('docs/flowchart.png');
    expect(html).toContain('skipped: photo');
    expect(html).toContain('uses author-made docs/chart-dark.png');
    expect(html.match(/src="data:image\//g)!.length).toBeGreaterThan(10);
    expect(html).not.toMatch(/src="(?!data:)/); // nothing loaded from disk or network
    rmSync(file);
    expect(snapshot(repo)).toEqual(before);
  });

  it('--preview accepts a file name but does not swallow a Markdown path', async () => {
    const custom = await invoke(['--preview', 'out.html', 'guide/intro.md']);
    expect(custom.code).toBe(0);
    expect(existsSync(join(repo, 'out.html'))).toBe(true);
    rmSync(join(repo, 'out.html'));
    const positional = await invoke(['--preview', 'guide/intro.md']);
    expect(positional.out).toContain('Markdown: guide/intro.md');
    expect(existsSync(join(repo, DEFAULT_PREVIEW_FILE))).toBe(true);
    rmSync(join(repo, DEFAULT_PREVIEW_FILE));
  });

  it('applies --include and --exclude', async () => {
    const { out } = await invoke(['--include', '*.jpg', '--exclude', 'docs/logo.png']);
    expect(out).toMatch(/^convert\s+forced\s+[01]\.\d\d\s+docs\/photo\.jpg/m);
    expect(out).toMatch(/^skip\s+excluded\s+1\.00\s+docs\/logo\.png/m);
  });

  it('rejects bad colors, unknown options and conflicting modes, changing nothing', async () => {
    const before = snapshot(repo);
    expect((await invoke(['--bg', 'nope'])).code).toBe(2);
    expect((await invoke(['--fg', '#0008'])).code).toBe(2);
    expect((await invoke(['--frobnicate'])).code).toBe(2);
    for (const flags of [
      ['--write', '--check'],
      ['--check', '--refresh'],
    ]) {
      const { code, err } = await invoke(flags);
      expect(code).toBe(2);
      expect(err).toMatch(/exclude each other|no meaning/);
    }
    expect((await invoke(['--write', '--bg', 'nope'])).code).toBe(2);
    const missing = await invoke(['--include']);
    expect(missing.code).toBe(2);
    expect(missing.err).toMatch(
      /^darkreadme: .*--include.*\nRun "darkreadme --help" for usage\.\n$/,
    );
    expect(missing.out).toBe('');
    expect(snapshot(repo)).toEqual(before);
  });

  it('exits 1 with a message when no Markdown file is found', async () => {
    const { code, err } = await invoke([], join(repo, 'docs'));
    expect(code).toBe(1);
    expect(err).toContain('README.md');
  });

  it('prints help and version', async () => {
    const help = await invoke(['--help']);
    expect(help.code).toBe(0);
    expect(help.out).toMatch(/^Usage: darkreadme /);
    expect(help.out).toContain('--include <glob>');
    expect(help.out).toContain('<!-- darkreadme-ignore -->');
    expect(help.out).toMatch(/Exit codes: 0 success; 1 .*; 2 invalid arguments/s);
    expect((await invoke(['--version'])).out).toMatch(/^\d+\.\d+\.\d+\n$/);
  });
});
