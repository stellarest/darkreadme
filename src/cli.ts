#!/usr/bin/env node
/**
 * darkreadme command line: the dry run (default) reports what `--write` would
 * do, `--check` fails when something is out of date, `--write` does it.
 */

import { readFileSync, realpathSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseOpaqueColor } from './color/css.js';
import { createDarkTransform, DEFAULT_BG, DEFAULT_FG } from './color/transform.js';
import { renderPreview } from './preview.js';
import { formatChanges, formatJson, formatText } from './report.js';
import { execute, settingsOf, type Execution, type Mode } from './write/index.js';
import { ManifestError } from './write/manifest.js';

const HELP = `Usage: darkreadme [options] [paths...]

Dark-mode versions of your README images, in one command. Without --write or
--check this is a dry run: it reports what --write would do and changes nothing.

  paths                   Markdown files, directories or globs (default: README.md)
  --write                 generate dark variants and rewrite the Markdown
  --check                 exit 1 if a variant is missing or stale or a reference is not
                          rewritten yet; change nothing (for CI)
  --no-rewrite            variants and generation record only, leave the Markdown alone
  --allow-doxygen         also rewrite Markdown files that a Doxygen configuration reads
                          (Doxygen prints <picture> as text; they are left alone by default)
  --refresh               regenerate every recorded variant that is in use
  --include <glob>        force-convert matching images even if the classifier would skip
  --exclude <glob>        never convert matching images
  --bg <color>            dark background color (default #0d1117)
  --fg <color>            dark foreground color (default #f0f6fc)
  --bright-ink            on a transparent canvas, give dark ink the full foreground
                          color even though it does not read on a light page
  --preview [file]        write an HTML preview (default darkreadme-preview.html)
  --json                  machine-readable report
  -h, --help              show this help
  -v, --version           show the version

Skip one image: put <!-- darkreadme-ignore --> at the end of its line, or alone
on the line before it (blank lines in between do not count).

Exit codes: 0 success; 1 --check found something out of date, no Markdown file
was found, or a file could not be written; 2 invalid arguments or an unreadable
.darkreadme.json.
`;

export const DEFAULT_PREVIEW_FILE = 'darkreadme-preview.html';

/** Report a usage error: the message and a pointer to --help, exit code 2. */
function usageError(io: CliIo, message: string): number {
  io.stderr(`darkreadme: ${message}\nRun "darkreadme --help" for usage.\n`);
  return 2;
}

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
        'allow-doxygen': { type: 'boolean' },
        refresh: { type: 'boolean' },
        'bright-ink': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (error) {
    return usageError(io, (error as Error).message);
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
  if (values.write && values.check) {
    return usageError(io, '--write and --check exclude each other.');
  }
  if (values.check && values.refresh) {
    return usageError(io, '--refresh regenerates variants; it has no meaning with --check.');
  }
  const mode: Mode = values.write ? 'write' : values.check ? 'check' : 'dry-run';

  const colors: { bg: [number, number, number]; fg: [number, number, number] } = {
    bg: [...DEFAULT_BG],
    fg: [...DEFAULT_FG],
  };
  for (const name of ['bg', 'fg'] as const) {
    const value = values[name];
    if (value === undefined) continue;
    const color = parseOpaqueColor(value);
    if (!color) {
      return usageError(
        io,
        `--${name} must be an opaque CSS color such as #0d1117, got "${value}".`,
      );
    }
    colors[name] = color;
  }

  const brightInk = values['bright-ink'] ?? false;

  let execution: Execution;
  try {
    execution = await execute({
      cwd: io.cwd,
      paths: positionals,
      include: values.include ?? [],
      exclude: values.exclude ?? [],
      mode,
      rewrite: !values['no-rewrite'],
      allowDoxygen: values['allow-doxygen'] ?? false,
      refresh: values.refresh ?? false,
      brightInk,
      colors,
      toolVersion: version(),
    });
  } catch (error) {
    if (error instanceof ManifestError) {
      io.stderr(`darkreadme: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
  const { report } = execution;
  for (const arg of report.unmatched) io.stderr(`darkreadme: no Markdown file matches "${arg}"\n`);
  if (report.files.length === 0) return 1;

  io.stdout(
    values.json
      ? formatJson(report, version(), settingsOf(colors, brightInk), execution, mode)
      : formatText(report, version(), mode) + formatChanges(execution, mode),
  );

  if (values.preview !== undefined) {
    const file = resolve(io.cwd, values.preview);
    await writeFile(file, await renderPreview(report, createDarkTransform(colors), { brightInk }));
    io.stderr(`Preview written to ${file}\n`);
  }
  if (mode === 'write') return (execution.result?.errors.length ?? 0) > 0 ? 1 : 0;
  if (mode === 'check') return execution.pending.length > 0 ? 1 : 0;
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
