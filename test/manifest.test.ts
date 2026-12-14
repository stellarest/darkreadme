import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { findDarkSibling } from '../src/discover/resolve.js';
import { run } from '../src/run.js';
import {
  contentHash,
  manifestKey,
  MANIFEST_FILE,
  ManifestError,
  parseManifest,
  readManifest,
  serializeManifest,
  type VariantRecord,
} from '../src/write/manifest.js';
import { fixture } from './helpers.js';

const H1 = '1'.repeat(64);
const H2 = 'a'.repeat(64);
const record = (source: string): VariantRecord => ({
  source,
  sourceSha256: H1,
  variantSha256: H2,
  settings: { bg: '#0d1117', fg: '#f0f6fc' },
  tool: '0.0.0',
  engine: 'raster-selective-2',
});

const temp: string[] = [];
afterAll(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'darkreadme-manifest-'));
  temp.push(dir);
  return dir;
};

describe('manifest serialization', () => {
  it('is deterministic: sorted variants, fixed key order, final newline', () => {
    const a = new Map([
      ['docs/b.dark.png', record('docs/b.png')],
      ['docs/a.dark.png', record('docs/a.png')],
    ]);
    // same content, different insertion and property order
    const shuffled: VariantRecord = {
      engine: 'raster-selective-2',
      tool: '0.0.0',
      settings: { fg: '#f0f6fc', bg: '#0d1117' },
      variantSha256: H2,
      sourceSha256: H1,
      source: 'docs/b.png',
    };
    const b = new Map([
      ['docs/a.dark.png', record('docs/a.png')],
      ['docs/b.dark.png', shuffled],
    ]);
    const text = serializeManifest({ variants: a });
    expect(serializeManifest({ variants: b })).toBe(text);
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).not.toContain('\r');
    const keys = [...text.matchAll(/^ {4}"([^"]+)": \{$/gm)].map((m) => m[1]);
    expect(keys).toEqual(['docs/a.dark.png', 'docs/b.dark.png']);
    expect(text.indexOf('"source"')).toBeLessThan(text.indexOf('"sourceSha256"'));
    expect(text.indexOf('"tool"')).toBeLessThan(text.indexOf('"engine"'));
  });

  it('sorts by code unit, not by locale', () => {
    const m = new Map([
      ['b.dark.png', record('b.png')],
      ['Z.dark.png', record('Z.png')],
      ['그림.dark.png', record('그림.png')],
      ['a.dark.png', record('a.png')],
    ]);
    const keys = [...serializeManifest({ variants: m }).matchAll(/^ {4}"([^"]+)": \{$/gm)].map(
      (x) => x[1],
    );
    expect(keys).toEqual(['Z.dark.png', 'a.dark.png', 'b.dark.png', '그림.dark.png']);
  });

  it('round-trips through parseManifest', () => {
    const m = { variants: new Map([['docs/a.dark.png', record('docs/a.png')]]) };
    const parsed = parseManifest(serializeManifest(m));
    expect(parsed.variants.get('docs/a.dark.png')).toEqual(record('docs/a.png'));
    expect(serializeManifest(parsed)).toBe(serializeManifest(m));
  });

  it('stores keys in NFC', () => {
    const nfd = '그림.dark.png'.normalize('NFD');
    const parsed = parseManifest(
      JSON.stringify({ version: 1, variants: { [nfd]: record('그림.png') } }),
    );
    expect([...parsed.variants.keys()]).toEqual(['그림.dark.png'.normalize('NFC')]);
    expect(manifestKey(nfd)).toBe('그림.dark.png'.normalize('NFC'));
  });

  it('rejects what it cannot trust instead of guessing', () => {
    expect(() => parseManifest('{')).toThrow(ManifestError);
    expect(() => parseManifest('[]')).toThrow(ManifestError);
    expect(() => parseManifest('{"version":2,"variants":{}}')).toThrow(/format version 2/);
    const bad = (patch: Partial<VariantRecord>) =>
      JSON.stringify({ version: 1, variants: { 'a.dark.png': { ...record('a.png'), ...patch } } });
    expect(() => parseManifest(bad({ sourceSha256: 'abc' }))).toThrow(/hashes/);
    expect(() => parseManifest(bad({ settings: { bg: 'black', fg: '#ffffff' } }))).toThrow(
      /settings/,
    );
    expect(() => parseManifest(bad({ tool: 3 as unknown as string }))).toThrow(/"tool"/);
  });

  it('reads an absent manifest as empty', () => {
    const dir = tempDir();
    expect(readManifest(dir)).toEqual({ manifest: { variants: new Map() }, text: null });
    writeFileSync(join(dir, MANIFEST_FILE), '\uFEFF{"version":1,"variants":{}}');
    expect(readManifest(dir).manifest.variants.size).toBe(0);
  });
});

describe('contentHash', () => {
  it('is the SHA-256 of raster bytes', async () => {
    const png = await fixture('flowchart-white.png');
    expect(contentHash(png)).toBe(createHash('sha256').update(png).digest('hex'));
    // the PNG signature holds a CRLF; binary files are never normalized
    const lf = Buffer.concat([png.subarray(0, 4), png.subarray(5)]);
    expect(contentHash(lf)).not.toBe(contentHash(png));
  });

  it('ignores CRLF versus LF in SVG, and nothing else', () => {
    const lf = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg">\n<rect fill="#fff"/>\n</svg>\n',
    );
    const crlf = Buffer.from(lf.toString().replace(/\n/g, '\r\n'));
    expect(contentHash(crlf)).toBe(contentHash(lf));
    const other = Buffer.from(lf.toString().replace('#fff', '#000'));
    expect(contentHash(other)).not.toBe(contentHash(lf));
  });
});

describe('generated files are not author-made', () => {
  it('findDarkSibling skips files the record lists', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'a.png'), await fixture('flowchart-white.png'));
    writeFileSync(join(dir, 'a.dark.png'), await fixture('diagram-dark.png'));
    expect(findDarkSibling(join(dir, 'a.png'))).toBe(join(dir, 'a.dark.png'));
    expect(findDarkSibling(join(dir, 'a.png'), (p) => p === join(dir, 'a.dark.png'))).toBeNull();
  });

  it('run() converts instead of adopting a recorded variant, and skips the variant itself', async () => {
    const repo = tempDir();
    mkdirSync(join(repo, '.git'));
    mkdirSync(join(repo, 'docs'));
    writeFileSync(join(repo, 'docs', 'a.png'), await fixture('flowchart-white.png'));
    writeFileSync(join(repo, 'docs', 'a.dark.png'), await fixture('diagram-dark.png'));
    writeFileSync(join(repo, 'README.md'), '![a](docs/a.png)\n![shown](docs/a.dark.png)\n');
    const base = { cwd: repo, paths: [], include: [], exclude: [] };

    const authorMade = await run(base);
    expect(authorMade.images.find((i) => i.path === 'docs/a.png')).toMatchObject({
      reason: 'adopted',
    });

    const generated = new Map([
      [join(repo, 'docs', 'a.dark.png').normalize('NFC'), join(repo, 'docs', 'a.png')],
    ]);
    const ours = await run({ ...base, generated });
    expect(ours.images.find((i) => i.path === 'docs/a.png')).toMatchObject({
      decision: 'convert',
      reason: 'light-background',
    });
    expect(ours.images.find((i) => i.path === 'docs/a.dark.png')).toMatchObject({
      decision: 'skip',
      reason: 'already-themed',
      detail: 'a dark variant generated by darkreadme',
    });
  });
});
