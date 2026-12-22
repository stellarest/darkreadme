// `--bright-ink` from the command line to the generation record.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createCanvasTone } from '../src/color/canvas.js';
import { createDarkTransform, DEFAULT_BG, DEFAULT_FG } from '../src/color/transform.js';
import { convertImage } from '../src/convert.js';
import { decodeRgba } from '../src/raster/pixels.js';
import {
  ENGINE_VERSIONS,
  parseManifest,
  sameSettings,
  serializeManifest,
  type VariantRecord,
} from '../src/write/manifest.js';
import { fixture } from './helpers.js';
import { cli, makeRepo, manifestOf, read, snapshot } from './repo.js';

const t = createDarkTransform();
const LOGO = {
  'README.md': '![Logo](logo.png)\n',
  'logo.png': '@logo-black-transparent.png',
};
const STALE = /generate\s+logo\.dark\.png\s+\(stale: other --bg\/--fg\/--bright-ink\)/;
const bytes = (repo: string, path: string) => readFileSync(join(repo, path));

describe('--bright-ink', () => {
  it('is off by default: the variant reads on both pages, and the record says nothing', async () => {
    const repo = makeRepo(LOGO);
    expect((await cli(repo, '--write')).code).toBe(0);
    const input = await fixture('logo-black-transparent.png');
    expect(bytes(repo, 'logo.dark.png').equals((await convertImage(input, t)).data)).toBe(true);
    expect(manifestOf(repo).get('logo.dark.png')?.settings).toEqual({
      bg: '#0d1117',
      fg: '#f0f6fc',
    });
    expect(read(repo, '.darkreadme.json')).not.toContain('brightInk');
    // Black became the lightest tone of the canvas, not --fg.
    const { data } = await decodeRgba(bytes(repo, 'logo.dark.png'));
    const colors = new Set<string>();
    for (let p = 0; p < data.length; p += 4)
      if (data[p + 3] === 255) colors.add([...data.subarray(p, p + 3)].join());
    const tones = createCanvasTone(DEFAULT_BG, DEFAULT_FG)!;
    expect(colors).toContain(tones.rgb8([0, 0, 0], DEFAULT_FG, true).join());
    expect(colors).not.toContain(DEFAULT_FG.join());
  });

  it('writes the full foreground color, records it, and is stale only against the other setting', async () => {
    const repo = makeRepo(LOGO);
    await cli(repo, '--write');
    const usual = snapshot(repo);

    // Turning it on: the variant is made again, with its own bytes.
    expect((await cli(repo, '--check')).code).toBe(0);
    expect((await cli(repo, '--check', '--bright-ink')).code).toBe(1);
    expect((await cli(repo, '--write', '--bright-ink')).out).toMatch(STALE);
    const input = await fixture('logo-black-transparent.png');
    const bright = (await convertImage(input, t, { brightInk: true })).data;
    expect(bytes(repo, 'logo.dark.png').equals(bright)).toBe(true);
    expect(manifestOf(repo).get('logo.dark.png')?.settings).toEqual({
      bg: '#0d1117',
      fg: '#f0f6fc',
      brightInk: true,
    });

    // It is up to date for the same option, and a second run changes nothing.
    const before = snapshot(repo);
    expect((await cli(repo, '--check', '--bright-ink')).code).toBe(0);
    await cli(repo, '--write', '--bright-ink');
    expect(snapshot(repo)).toEqual(before);

    // Turning it off again leads back to where it began.
    expect((await cli(repo, '--check')).code).toBe(1);
    expect((await cli(repo, '--write')).out).toMatch(STALE);
    expect(snapshot(repo)).toEqual(usual);
  });

  it('does not make the records of earlier versions stale', async () => {
    const repo = makeRepo(LOGO);
    await cli(repo, '--write', '--bright-ink');
    // What 0.1.1 left behind: these bytes, no field, and its engine version.
    const path = join(repo, '.darkreadme.json');
    const { variants } = parseManifest(readFileSync(path, 'utf8'));
    variants.set('logo.dark.png', {
      ...variants.get('logo.dark.png')!,
      settings: { bg: '#0d1117', fg: '#f0f6fc' },
      engine: 'raster-selective-6',
    });
    writeFileSync(path, serializeManifest({ variants }));
    const before = snapshot(repo);
    expect((await cli(repo, '--check')).code).toBe(0);
    await cli(repo, '--write');
    expect(snapshot(repo)).toEqual(before);
    // --refresh gives the variant its new tone.
    await cli(repo, '--write', '--refresh');
    expect(manifestOf(repo).get('logo.dark.png')?.engine).toBe(ENGINE_VERSIONS.raster);
    const input = await fixture('logo-black-transparent.png');
    expect(bytes(repo, 'logo.dark.png').equals((await convertImage(input, t)).data)).toBe(true);
  });

  it('converts what would not read on a light page, and does not trust that verdict without it', async () => {
    const repo = makeRepo({
      'README.md': '![Logo](logo.svg)\n',
      'logo.svg': '@svg-canvas-half-panel.svg',
    });
    const refused = await cli(repo);
    expect(refused.out).toMatch(/would not read on a light page/);
    await cli(repo, '--write', '--bright-ink');
    expect(read(repo, 'logo.dark.svg')).toContain('<svg');
    // The record holds a decision made with the option. Without it the image
    // is judged again.
    const json = JSON.parse((await cli(repo, '--json')).out) as {
      images: { decision: string; detail?: string; metrics?: { lightPage?: unknown } }[];
    };
    expect(json.images[0]?.decision).toBe('skip');
    expect(json.images[0]?.detail).toMatch(/would not read on a light page/);
    expect(json.images[0]?.metrics?.lightPage).toMatchObject({ lostShare: 1 });
  });

  it('applies the usual tone to an image that --include forces', async () => {
    const repo = makeRepo({
      'README.md': '![Lines](lines.png)\n',
      'lines.png': '@canvas-line-over-box.png',
    });
    await cli(repo, '--write', '--include', 'lines.png');
    const input = await fixture('canvas-line-over-box.png');
    expect(bytes(repo, 'lines.dark.png').equals((await convertImage(input, t)).data)).toBe(true);
    await cli(repo, '--write', '--include', 'lines.png', '--bright-ink');
    const bright = (await convertImage(input, t, { brightInk: true })).data;
    expect(bytes(repo, 'lines.dark.png').equals(bright)).toBe(true);
  });

  it('is in --help and in the settings of the JSON report', async () => {
    const repo = makeRepo(LOGO);
    expect((await cli(repo, '--help')).out).toMatch(/--bright-ink\s+on a transparent canvas/);
    const settings = async (...args: string[]) =>
      (JSON.parse((await cli(repo, '--json', ...args)).out) as { settings: object }).settings;
    expect(await settings()).toEqual({ bg: '#0d1117', fg: '#f0f6fc' });
    expect(await settings('--bright-ink')).toEqual({
      bg: '#0d1117',
      fg: '#f0f6fc',
      brightInk: true,
    });
  });
});

describe('the record of --bright-ink', () => {
  const record = (settings: VariantRecord['settings']): VariantRecord => ({
    source: 'a.png',
    sourceSha256: '1'.repeat(64),
    variantSha256: 'a'.repeat(64),
    settings,
    tool: '0.0.0',
    engine: 'raster-selective-8',
  });
  const page = { bg: '#0d1117', fg: '#f0f6fc' };

  it('is written only when the option was on, and survives a round trip', () => {
    const variants = new Map([
      ['a.dark.png', record(page)],
      ['b.dark.png', record({ ...page, brightInk: true })],
    ]);
    const text = serializeManifest({ variants });
    expect(text.match(/"brightInk": true/g)).toHaveLength(1);
    expect(parseManifest(text).variants).toEqual(variants);
    // `false` means the same as nothing, and anything else is refused.
    const off = parseManifest(text.replace('"brightInk": true', '"brightInk": false'));
    expect(off.variants.get('b.dark.png')?.settings).toEqual(page);
    expect(() => parseManifest(text.replace('"brightInk": true', '"brightInk": "yes"'))).toThrow(
      /brightInk/,
    );
  });

  it('counts when settings are compared', () => {
    expect(sameSettings(page, { ...page })).toBe(true);
    expect(sameSettings(page, { ...page, brightInk: true })).toBe(false);
    expect(sameSettings({ ...page, brightInk: true }, { ...page, brightInk: true })).toBe(true);
  });
});
