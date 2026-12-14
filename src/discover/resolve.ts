/**
 * Discovery, part 2: turn the `src` of an image reference into a file on
 * disk (SPEC 4.1), and find author-made dark variants next to it.
 */

import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export type ThemeFragment = 'dark' | 'light' | null;

export type ResolvedSource =
  | { type: 'local'; path: string; themeFragment: ThemeFragment }
  /** `path`: where the file would be, inside the repository. */
  | { type: 'missing'; path: string; themeFragment: ThemeFragment }
  | {
      type: 'remote' | 'data' | 'empty' | 'outside-root';
      themeFragment: ThemeFragment;
    };

/** Nearest ancestor directory that contains `.git`, or null. */
export function findRepositoryRoot(startDir: string): string | null {
  let dir = resolve(startDir);
  for (;;) {
    if (existsSync(join(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Find `path` on disk, tolerating Unicode normalization differences: a
 * Markdown file usually spells "한글.png" in NFC while macOS may have stored
 * the file name in NFD (or the other way round on other systems).
 */
function locate(path: string): string | null {
  if (isFile(path)) return path;
  for (const form of ['NFC', 'NFD'] as const) {
    const candidate = path.normalize(form);
    if (candidate !== path && isFile(candidate)) return candidate;
  }
  // Last resort: compare normalized names against the directory listing.
  const dir = dirname(path);
  const wanted = basename(path).normalize('NFC');
  try {
    for (const entry of readdirSync(dir)) {
      if (entry.normalize('NFC') === wanted && isFile(join(dir, entry))) return join(dir, entry);
    }
  } catch {
    // directory does not exist
  }
  return null;
}

/**
 * @param src        the URL as written in the Markdown
 * @param markdownFile absolute path of the Markdown file
 * @param root       absolute path of the repository root
 */
export function resolveSource(src: string, markdownFile: string, root: string): ResolvedSource {
  let url = src.trim();
  let themeFragment: ThemeFragment = null;
  const hash = url.indexOf('#');
  if (hash !== -1) {
    const fragment = url.slice(hash + 1).toLowerCase();
    if (fragment === 'gh-dark-mode-only') themeFragment = 'dark';
    else if (fragment === 'gh-light-mode-only') themeFragment = 'light';
    url = url.slice(0, hash);
  }
  const query = url.indexOf('?');
  if (query !== -1) url = url.slice(0, query);

  if (/^data:/i.test(src.trim())) return { type: 'data', themeFragment };
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//'))
    return { type: 'remote', themeFragment };
  if (url === '') return { type: 'empty', themeFragment };

  const fromRoot = url.startsWith('/');
  const base = fromRoot ? root : dirname(markdownFile);
  const attempts = [url.split('/').map(safeDecode).join('/'), url];
  let inside: string | null = null;
  for (const attempt of attempts) {
    const target = resolve(base, fromRoot ? attempt.replace(/^\/+/, '') : attempt);
    const rel = relative(root, target);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) continue;
    inside ??= target;
    const found = locate(target);
    if (found) {
      // A file in a directory that is a symbolic link to a place outside the
      // repository: its variant would be written outside. (A file that is
      // itself such a link is read, and its variant lands next to the link.)
      if (!directoryInside(root, found)) return { type: 'outside-root', themeFragment };
      return { type: 'local', path: found, themeFragment };
    }
  }
  return inside !== null
    ? { type: 'missing', path: inside, themeFragment }
    : { type: 'outside-root', themeFragment };
}

/** Whether the directory of `path`, with symbolic links followed, lies in `root`. */
function directoryInside(root: string, path: string): boolean {
  try {
    const rel = relative(realpathSync(root), realpathSync(dirname(path)));
    return !rel.startsWith('..') && !isAbsolute(rel);
  } catch {
    return true;
  }
}

const SUFFIXES = ['-', '_', '.'] as const;

/**
 * Look for an author-made dark variant next to `imagePath` (SPEC 4.1):
 * `name-dark.ext`, `name_dark.ext`, `name.dark.ext`, or the `-dark` partner of
 * a `-light` file. Names are matched exactly against the directory listing,
 * so the result does not depend on the case sensitivity of the file system.
 * Files for which `generated` returns true were made by darkreadme and are
 * not author-made.
 */
export function findDarkSibling(
  imagePath: string,
  generated: (path: string) => boolean = () => false,
): string | null {
  const dir = dirname(imagePath);
  const ext = extname(imagePath);
  const stem = basename(imagePath, ext);
  let entries: Set<string>;
  try {
    entries = new Set(readdirSync(dir));
  } catch {
    return null;
  }
  const candidates: string[] = [];
  for (const s of SUFFIXES) {
    if (stem.toLowerCase().endsWith(`${s}light`)) {
      const head = stem.slice(0, -5);
      const light = stem.slice(-5);
      // keep the capitalization style of "light": light -> dark, Light -> Dark, LIGHT -> DARK
      const dark = light === 'LIGHT' ? 'DARK' : light.charAt(0) === 'L' ? 'Dark' : 'dark';
      candidates.push(`${head}${dark}${ext}`);
    }
  }
  for (const s of SUFFIXES) candidates.push(`${stem}${s}dark${ext}`);
  for (const candidate of candidates) {
    if (
      candidate !== basename(imagePath) &&
      entries.has(candidate) &&
      isFile(join(dir, candidate)) &&
      !generated(join(dir, candidate))
    ) {
      return join(dir, candidate);
    }
  }
  return null;
}

/** Path relative to `from`, always with forward slashes. */
export function posixRelative(from: string, to: string): string {
  return relative(from, to).split(sep).join('/');
}
