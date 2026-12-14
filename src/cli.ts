#!/usr/bin/env node
/**
 * darkreadme command line. This version implements the dry run only: it
 * reports what would change and never modifies a repository file.
 */

import { readFileSync, realpathSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseOpaqueColor } from './color/css.js';
import { createDarkTransform, DEFAULT_BG, DEFAULT_FG } from './color/transform.js';
import { renderPreview } from './preview.js';
import { formatJson, formatText } from './report.js';
import { run } from './run.js';

const HELP = `darkreadme [paths...]     dry run: report what would change, change nothing

  paths                   Markdown files, directories or globs (default: README.md)
  --include <glob>        force-convert matching images even if the classifier would skip
  --exclude <glob>        never convert matching images
  --bg <color>            dark background color (default #0d1117)
  --fg <color>            dark foreground color (default #f0f6fc)
  --preview [file]        write an HTML preview (default darkreadme-preview.html)
  --json                  machine-readable report
  -h, --help              show this help
  -v, --version           show the version

Not available yet in this version: --write, --check, --no-rewrite.
`;

export const DEFAULT_PREVIEW_FILE = 'darkreadme-preview.html';

export interface CliIo {
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

function version(): string {
  const pkg = JSON.parse(
    readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
  ) as {
    version: string;
  };
  return pkg.version;
}

const hex = (rgb: readonly number[]) =>
  '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');

/**
 * `--preview` takes an optional value, which parseArgs cannot express. Turn
 * `--preview` into `--preview=<default>` unless the next argument is an HTML
 * file name, so that `darkreadme --preview README.md` still reads README.md.
 */
function normalizePreview(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--') {
      out.push(...argv.slice(i));
      break;
    }
    if (arg === '--preview') {
      const next = argv[i + 1];
      if (next !== undefined && /\.html?$/i.test(next) && !next.startsWith('-')) {
        out.push(`--preview=${next}`);
        i++;
      } else out.push(`--preview=${DEFAULT_PREVIEW_FILE}`);
    } else out.push(arg);
  }
  return out;
}

/** Run the CLI. Returns the process exit code. */
export async function main(argv: string[], io: CliIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: normalizePreview(argv),
      allowPositionals: true,
      options: {
        include: { type: 'string', multiple: true },
        exclude: { type: 'string', multiple: true },
        bg: { type: 'string' },
        fg: { type: 'string' },
        preview: { type: 'string' },
        json: { type: 'boolean' },
        write: { type: 'boolean' },
        check: { type: 'boolean' },
        'no-rewrite': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (error) {
    io.stderr(`darkreadme: ${(error as Error).message}\n\n${HELP}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    io.stdout(HELP);
    return 0;
  }
  if (values.version) {
    io.stdout(`${version()}\n`);
    return 0;
  }
  for (const flag of ['write', 'check', 'no-rewrite'] as const) {
    if (values[flag]) {
      io.stderr(
        `darkreadme: --${flag} is not available in this version; only the dry run is implemented.\n`,
      );
      return 2;
    }
  }

  const colors: { bg: [number, number, number]; fg: [number, number, number] } = {
    bg: [...DEFAULT_BG],
    fg: [...DEFAULT_FG],
  };
  for (const name of ['bg', 'fg'] as const) {
    const value = values[name];
    if (value === undefined) continue;
    const color = parseOpaqueColor(value);
    if (!color) {
      io.stderr(
        `darkreadme: --${name} must be an opaque CSS color such as #0d1117, got "${value}".\n`,
      );
      return 2;
    }
    colors[name] = color;
  }

  const report = await run({
    cwd: io.cwd,
    paths: positionals,
    include: values.include ?? [],
    exclude: values.exclude ?? [],
  });
  for (const arg of report.unmatched) io.stderr(`darkreadme: no Markdown file matches "${arg}"\n`);
  if (report.files.length === 0) return 1;

  const settings = { bg: hex(colors.bg), fg: hex(colors.fg) };
  io.stdout(values.json ? formatJson(report, version(), settings) : formatText(report, version()));

  if (values.preview !== undefined) {
    const file = resolve(io.cwd, values.preview);
    await writeFile(file, await renderPreview(report, createDarkTransform(colors)));
    io.stderr(`Preview written to ${file}\n`);
  }
  return 0;
}

const invokedDirectly = (() => {
  try {
    // realpath: npm runs the bin through a symlink in node_modules/.bin.
    return (
      process.argv[1] !== undefined &&
      fileURLToPath(import.meta.url) === realpathSync(resolve(process.argv[1]))
    );
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  main(process.argv.slice(2), {
    cwd: process.cwd(),
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(
        `darkreadme: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
      );
      process.exitCode = 1;
    },
  );
}
