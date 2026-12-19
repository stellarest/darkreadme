/**
 * Markdown files that Doxygen also reads (SPEC 4.4, "Files that other tools
 * also read"). Doxygen prints `<picture>` and `<source>` as text, so a file it
 * reads is not rewritten. This module finds Doxygen configuration files,
 * reads the few settings that decide which files Doxygen takes in, and tells
 * whether a configuration reads a given Markdown file. It reads files only:
 * no Doxygen is run.
 *
 * The parsing follows Doxygen 1.9.8 (`src/configimpl.l`): a line that starts
 * with `#` is a comment, and so is the rest of a value from a `#` outside
 * quotes; `\` at the end of a line continues it; list values are separated by
 * white space or commas, `"…"` quotes a value and `\"` is a quote inside it;
 * booleans are yes/true/1/all. Where darkreadme cannot tell what Doxygen would
 * read, it assumes the file is read: an environment or build variable, an
 * `@INCLUDE` it cannot find, a path that does not exist here.
 */

import { readdirSync, readFileSync, realpathSync, statSync, type Dirent } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * Directory names never searched for configurations: dependencies, build
 * output and tool caches. Hidden directories (`.git`, `.venv`, …) and nested
 * repositories (a directory with its own `.git`) are skipped too.
 */
export const DOXYGEN_SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set([
  'node_modules',
  'bower_components',
  'vendor',
  'third_party',
  'third-party',
  'thirdparty',
  '3rdparty',
  'external',
  'extern',
  'deps',
  '_deps',
  'build',
  'builds',
  '_build',
  'out',
  'dist',
  'target',
  'venv',
  '__pycache__',
  'site-packages',
  'Pods',
  'Carthage',
]);

/** The search gives up after this many directories (see `DoxygenSearch.stopped`). */
export const DOXYGEN_SEARCH_LIMIT = 50_000;

/** `Doxyfile`, `Doxyfile.*` or `*.doxyfile`, in any case. */
export function isDoxygenConfigName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === 'doxyfile' || lower.startsWith('doxyfile.') || lower.endsWith('.doxyfile');
}

function skippedDirectory(name: string): boolean {
  return (
    name.startsWith('.') ||
    DOXYGEN_SKIPPED_DIRECTORIES.has(name) ||
    name.toLowerCase().startsWith('cmake-build-')
  );
}

export interface DoxygenSearch {
  root: string;
  /** Absolute paths, sorted. */
  configs: string[];
  /** Directories read. */
  directories: number;
  /** The search hit DOXYGEN_SEARCH_LIMIT: there may be configurations it did not see. */
  stopped: boolean;
}

function isFileEntry(dir: string, entry: Dirent): boolean {
  if (entry.isFile()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return statSync(join(dir, entry.name)).isFile();
  } catch {
    return false;
  }
}

/** Every Doxygen configuration file below `root`. Symbolic links to directories are not followed. */
export function findDoxygenConfigs(
  root: string,
  limit: number = DOXYGEN_SEARCH_LIMIT,
): DoxygenSearch {
  const search: DoxygenSearch = { root, configs: [], directories: 0, stopped: false };
  const pending = [resolve(root)];
  while (pending.length > 0) {
    if (search.directories >= limit) {
      search.stopped = true;
      break;
    }
    const dir = pending.pop() as string;
    search.directories++;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    if (dir !== search.root && entries.some((entry) => entry.name === '.git')) continue;
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!skippedDirectory(entry.name)) pending.push(join(dir, entry.name));
      } else if (isDoxygenConfigName(entry.name) && isFileEntry(dir, entry))
        search.configs.push(join(dir, entry.name));
    }
  }
  search.configs.sort();
  return search;
}

/** One value of a setting. `unresolved`: why its meaning cannot be known here. */
export interface DoxygenValue {
  text: string;
  unresolved?: string;
}

export interface DoxygenConfig {
  path: string;
  /** The directory relative paths are read against. */
  dir: string;
  input: DoxygenValue[];
  mainpage: DoxygenValue[];
  filePatterns: DoxygenValue[];
  /** `unknown` when the value cannot be known (read as YES). */
  recursive: 'yes' | 'no' | 'unknown';
  /** Why the configuration as a whole cannot be read, if so. */
  unreadable?: string;
}

const VARIABLE = /\$\([^)]*\)?|\$\{[^}]*\}?|@[A-Za-z_][A-Za-z0-9_]*@/;

/** Cut a value at a `#` outside quotes (Doxygen's stripComment). */
function stripComment(value: string): string {
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const c = value.charAt(i);
    if (c === '\\') i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && c === '#') return value.slice(0, i).trim();
  }
  return value;
}

/** Split a list value like Doxygen's processList (white space and commas, quotes, `\"`). */
export function splitDoxygenList(value: string): string[] {
  const s = stripComment(value.trim());
  const out: string[] = [];
  let element = '';
  let quoted = false;
  const push = () => {
    if (element !== '') out.push(element);
    element = '';
  };
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    if (c === '\\') {
      if (s.charAt(i + 1) === '"') element += '"';
      else element += s.slice(i, i + 2);
      i++;
    } else if (c === '"') {
      if (quoted) {
        quoted = false;
        push();
      } else quoted = true;
    } else if (!quoted && (c === ',' || ' \t\n\r\f\v'.includes(c))) push();
    else element += c;
  }
  push();
  return out;
}

/** A string value: comment removed, outer quotes taken off. */
function stringValue(value: string): string[] {
  let s = stripComment(value.trim()).trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1);
  s = s.replace(/\\"/g, '"');
  return s === '' ? [] : [s];
}

function toValue(text: string): DoxygenValue {
  return VARIABLE.test(text) ? { text, unresolved: `${text} depends on a variable` } : { text };
}

/** Logical lines: CRLF normalized, `\` continuations joined, comment lines dropped. */
function logicalLines(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let current: string | null = null;
  for (const line of lines) {
    if (current === null && line.trimStart().startsWith('#')) continue;
    const continued = /\\[ \t]*$/.test(line);
    const body = continued ? line.replace(/\\[ \t]*$/, '') : line;
    current = current === null ? body : `${current} ${body}`;
    if (!continued) {
      out.push(current);
      current = null;
    }
  }
  if (current !== null) out.push(current);
  return out;
}

const MAX_INCLUDE_DEPTH = 10;

function unknownEverything(config: DoxygenConfig, why: string): void {
  const value = { text: '', unresolved: why };
  config.input.push(value);
  config.mainpage.push(value);
  config.filePatterns.push(value);
  config.recursive = 'unknown';
}

function readInto(
  config: DoxygenConfig,
  text: string,
  includePath: string[],
  stack: string[],
): void {
  for (const line of logicalLines(text)) {
    const match = /^\s*(@INCLUDE_PATH|@INCLUDE|[A-Za-z_][A-Za-z0-9_]*)[ \t]*(\+?=)(.*)$/i.exec(
      line,
    );
    if (!match) continue;
    const tag = (match[1] as string).toUpperCase();
    const append = match[2] === '+=';
    const raw = match[3] as string;
    if (tag === '@INCLUDE_PATH') {
      includePath.splice(0, includePath.length, ...splitDoxygenList(raw));
    } else if (tag === '@INCLUDE') {
      const name = stringValue(raw)[0] ?? '';
      const why = `@INCLUDE ${name || '(empty)'}`;
      if (name === '' || VARIABLE.test(name)) {
        unknownEverything(config, `${why} depends on a variable`);
        continue;
      }
      const candidates = isAbsoluteAnywhere(name)
        ? [name]
        : [...includePath.map((dir) => resolve(config.dir, dir, name)), resolve(config.dir, name)];
      const found = candidates.find((path) => {
        try {
          return statSync(path).isFile();
        } catch {
          return false;
        }
      });
      if (!found) unknownEverything(config, `${why} cannot be found`);
      else if (stack.includes(found) || stack.length >= MAX_INCLUDE_DEPTH)
        unknownEverything(config, `${why} is included in a loop`);
      else {
        let included: string;
        try {
          included = readFileSync(found, 'utf8');
        } catch {
          unknownEverything(config, `${why} cannot be read`);
          continue;
        }
        readInto(config, included, includePath, [...stack, found]);
      }
    } else if (tag === 'INPUT' || tag === 'FILE_PATTERNS' || tag === 'USE_MDFILE_AS_MAINPAGE') {
      const values = (
        tag === 'USE_MDFILE_AS_MAINPAGE' ? stringValue(raw) : splitDoxygenList(raw)
      ).map(toValue);
      const list =
        tag === 'INPUT'
          ? config.input
          : tag === 'FILE_PATTERNS'
            ? config.filePatterns
            : config.mainpage;
      if (!append) list.length = 0;
      list.push(...values);
    } else if (tag === 'RECURSIVE') {
      const value = (stringValue(raw)[0] ?? '').toLowerCase();
      config.recursive = VARIABLE.test(value)
        ? 'unknown'
        : ['yes', 'true', '1', 'all'].includes(value)
          ? 'yes'
          : 'no';
    }
  }
}

/**
 * Read the settings of a Doxygen configuration file that decide which files
 * it takes in. Tag names are matched in any case (Doxygen itself wants upper
 * case; reading more files as inputs is the safe side).
 */
export function readDoxygenConfig(path: string): DoxygenConfig {
  const config: DoxygenConfig = {
    path,
    dir: dirname(path),
    input: [],
    mainpage: [],
    filePatterns: [],
    recursive: 'no',
  };
  let text: string;
  try {
    text = readFileSync(path, 'utf8'); // Doxygen's default DOXYFILE_ENCODING
  } catch (error) {
    config.unreadable = `cannot be read (${(error as NodeJS.ErrnoException).code ?? 'error'})`;
    unknownEverything(config, config.unreadable);
    return config;
  }
  readInto(config, text, [], [path]);
  return config;
}

/** Absolute on any platform: `/x`, `\x`, `C:\x`, `C:/x`. */
function isAbsoluteAnywhere(path: string): boolean {
  return isAbsolute(path) || /^[A-Za-z]:[\\/]/.test(path) || /^[\\/]/.test(path);
}

/** Lower-case POSIX form of an absolute path, for comparisons. */
function key(path: string): string {
  return path.split(sep).join('/').toLowerCase();
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function kindOf(path: string): 'file' | 'directory' | null {
  try {
    const stat = statSync(path);
    return stat.isFile() ? 'file' : stat.isDirectory() ? 'directory' : null;
  } catch {
    return null;
  }
}

/** Doxygen wildcard (`*`, `?`, `[…]`) to a case-insensitive regular expression. */
function wildcard(pattern: string): RegExp {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern.charAt(i);
    if (c === '*') re += '.*';
    else if (c === '?') re += '.';
    else if (c === '[') {
      const close = pattern.indexOf(']', i + 1);
      if (close === -1) re += '\\[';
      else {
        const body = pattern.slice(i + 1, close).replace(/\\/g, '\\\\');
        re += `[${body.startsWith('!') ? `^${body.slice(1)}` : body}]`;
        i = close;
      }
    } else re += c.replace(/[.+^$(){}|\\/]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

/**
 * Path segments of a value, with `\` read as `/`, `.` dropped and `..`
 * applied where it can be. Leading `..` segments are dropped.
 */
function segments(text: string): string[] {
  const out: string[] = [];
  for (const part of text.replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part.toLowerCase());
  }
  return out;
}

/** The literal part of a value after its last variable. */
function literalTail(text: string): string {
  const all = new RegExp(VARIABLE.source, 'g');
  let end = 0;
  for (let m = all.exec(text); m !== null; m = all.exec(text)) end = m.index + m[0].length;
  return text.slice(end);
}

/** True when the last segments of `path` are `tail` (as far as both go). */
function endsWith(path: string[], tail: string[]): boolean {
  const n = Math.min(path.length, tail.length);
  for (let i = 1; i <= n; i++) if (path[path.length - i] !== tail[tail.length - i]) return false;
  return true;
}

/** Where a value points, read against the configuration's directory; `\\` is a separator. */
function pathOf(config: DoxygenConfig, text: string): string {
  const path = sep === '\\' ? text : text.replace(/\\/g, '/');
  return isAbsoluteAnywhere(path) ? path : join(config.dir, path);
}

/** Why `config` reads `file`, or null when it does not. */
export function doxygenReadsFile(config: DoxygenConfig, file: string, root: string): string | null {
  const fileKey = key(real(file));
  const parentKey = fileKey.slice(0, fileKey.lastIndexOf('/'));
  const name = basename(file);
  // The file as seen from an unknown place: the root's own name, then the
  // path inside the repository.
  const rootReal = real(root);
  const inRepo = [
    basename(rootReal).toLowerCase(),
    ...relative(rootReal, real(file))
      .split(sep)
      .map((s) => s.toLowerCase()),
  ];
  const recursive = config.recursive !== 'no';
  const patternsMatch = (): boolean => {
    if (config.filePatterns.length === 0) return true;
    return config.filePatterns.some(
      (p) =>
        p.unresolved !== undefined || wildcard(p.text).test(name) || wildcard(p.text).test(fileKey),
    );
  };
  /**
   * A value whose place is unknown. `anywhere`: it starts at an unknown place
   * (an absolute path from another machine, a variable), so when it names the
   * file itself the name of the repository's folder need not match.
   */
  const namesFile = (tail: string[], anywhere: boolean): boolean =>
    endsWith(anywhere ? inRepo.slice(1) : inRepo, tail);
  /** …or it names a directory that holds the file. */
  const namesDirectory = (tail: string[]): boolean => {
    if (!patternsMatch()) return false;
    for (let depth = inRepo.length - 1; depth >= 1; depth--) {
      if (!recursive && depth !== inRepo.length - 1) break;
      if (endsWith(inRepo.slice(0, depth), tail)) return true;
    }
    return false;
  };
  const inDirectory = (dir: string): boolean => {
    const dirKey = key(real(dir));
    if (!fileKey.startsWith(`${dirKey}/`)) return false;
    if (!recursive && parentKey !== dirKey) return false;
    return patternsMatch();
  };
  const show = (dir: string) => {
    const rel = relative(rootReal, real(dir)).split(sep).join('/');
    return rel === '' ? 'the repository root' : rel.startsWith('..') ? dir : rel;
  };

  for (const value of config.mainpage) {
    if (value.unresolved !== undefined) {
      if (namesFile(segments(literalTail(value.text)), true))
        return `USE_MDFILE_AS_MAINPAGE: ${value.unresolved}`;
      continue;
    }
    const target = pathOf(config, value.text);
    const kind = kindOf(target);
    if (kind === 'file' && key(real(target)) === fileKey) return 'USE_MDFILE_AS_MAINPAGE names it';
    if (kind === null && namesFile(segments(value.text), isAbsoluteAnywhere(value.text)))
      return `USE_MDFILE_AS_MAINPAGE: ${value.text} does not exist here`;
  }

  if (config.input.length === 0) {
    if (inDirectory(config.dir))
      return `INPUT is empty, so Doxygen reads ${show(config.dir)}${recursive ? ' and below' : ''}`;
    return null;
  }
  for (const value of config.input) {
    if (value.unresolved !== undefined) {
      const tail = segments(literalTail(value.text));
      if (namesFile(tail, true) || namesDirectory(tail)) return `INPUT: ${value.unresolved}`;
      continue;
    }
    const target = pathOf(config, value.text);
    const kind = kindOf(target);
    if (kind === 'file') {
      if (key(real(target)) === fileKey) return 'INPUT names it';
    } else if (kind === 'directory') {
      if (inDirectory(target))
        return `INPUT names ${show(target)}${recursive ? ' (RECURSIVE = YES)' : ''}`;
    } else {
      const tail = segments(value.text);
      if (namesFile(tail, isAbsoluteAnywhere(value.text)) || namesDirectory(tail))
        return `INPUT: ${value.text} does not exist here`;
    }
  }
  return null;
}

export interface DoxygenReader {
  /** Absolute path of the configuration; null when the search for them stopped early. */
  config: string | null;
  reason: string;
}

/**
 * The Doxygen configurations of the repositories darkreadme works in, read
 * once per run.
 */
export class DoxygenConfigs {
  private readonly searches = new Map<string, DoxygenSearch>();
  private readonly parsed = new Map<string, DoxygenConfig>();

  constructor(private readonly limit: number = DOXYGEN_SEARCH_LIMIT) {}

  search(root: string): DoxygenSearch {
    const at = resolve(root);
    let search = this.searches.get(at);
    if (!search) {
      search = findDoxygenConfigs(at, this.limit);
      this.searches.set(at, search);
    }
    return search;
  }

  private config(path: string): DoxygenConfig {
    let config = this.parsed.get(path);
    if (!config) {
      config = readDoxygenConfig(path);
      this.parsed.set(path, config);
    }
    return config;
  }

  /** Every configuration that reads `file`, with the reason. */
  readers(file: string, root: string): DoxygenReader[] {
    const search = this.search(root);
    const out: DoxygenReader[] = [];
    for (const path of search.configs) {
      const reason = doxygenReadsFile(this.config(path), file, root);
      if (reason !== null) out.push({ config: path, reason });
    }
    if (search.stopped)
      out.push({
        config: null,
        reason: `the search for Doxygen configurations stopped after ${search.directories} directories`,
      });
    return out;
  }
}
