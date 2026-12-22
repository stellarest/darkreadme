// Throwaway repositories for the suites that run the command line. They are
// removed when the suite that made them is done.
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll } from 'vitest';
import { main } from '../src/cli.js';
import { MANIFEST_FILE, parseManifest } from '../src/write/manifest.js';
import { FIXTURES } from './helpers.js';

/** Folders to remove at the end. */
export const temp: string[] = [];
afterAll(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});

/** A throwaway repository: `files` maps paths to fixture names (`@name`) or text. */
export function makeRepo(files: Record<string, string>): string {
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

/** Run the command line in `repo`. */
export async function cli(repo: string, ...args: string[]) {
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
export function snapshot(
  dir: string,
  out = new Map<string, string>(),
  prefix = '',
): Map<string, string> {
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

export const read = (repo: string, path: string) => readFileSync(join(repo, path), 'utf8');
export const manifestOf = (repo: string) => parseManifest(read(repo, MANIFEST_FILE)).variants;
