/** Terminal and JSON renderings of a dry-run report (SPEC 4.5). */

import type { ImageReport, Report } from './run.js';
import type { Execution, Mode } from './write/index.js';
import type { VariantSettings } from './write/manifest.js';
import type { DoxygenReaderReport, Plan, VariantStatus } from './write/plan.js';

const HEADERS: Record<Mode, string> = {
  'dry-run': 'dry run: nothing is written',
  check: 'check: nothing is written',
  write: 'write',
};

export function formatText(report: Report, version: string, mode: Mode = 'dry-run'): string {
  const lines: string[] = [];
  lines.push(`darkreadme ${version} (${HEADERS[mode]})`);
  lines.push(report.files.length > 0 ? `Markdown: ${report.files.join(', ')}` : 'Markdown: none');
  lines.push('');
  if (report.images.length === 0) lines.push('No image references found.');
  for (const image of report.images) {
    const extra = [
      image.detail,
      image.adopted ? `uses ${image.adopted}` : null,
      image.references > 1 ? `${image.references} references` : null,
    ]
      .filter(Boolean)
      .join('; ');
    lines.push(
      `${image.decision.padEnd(8)}${image.reason.padEnd(21)}${image.confidence.toFixed(2)}  ${image.path}${extra ? `  (${extra})` : ''}`,
    );
  }
  lines.push('');
  const { totals } = report;
  const skips = Object.entries(totals.byReason)
    .filter(([reason]) => !['light-background', 'dark-on-transparent', 'forced'].includes(reason))
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([reason, count]) => `${count} ${reason}`)
    .join(', ');
  lines.push(
    `${totals.images} image${totals.images === 1 ? '' : 's'}: ${totals.convert} to convert, ${totals.skip} skipped${skips ? ` (${skips})` : ''}`,
  );
  return lines.join('\n') + '\n';
}

const STATUS_TEXT: Record<VariantStatus, string> = {
  new: 'new',
  missing: 'recorded but missing',
  'stale-source': 'stale: the source image changed',
  'stale-settings': 'stale: other --bg/--fg/--bright-ink',
  refresh: '--refresh',
  current: 'up to date',
  modified: 'edited after darkreadme wrote it; left alone',
  blocked: 'exists and was not made by darkreadme; left alone',
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const readerText = (readers: readonly DoxygenReaderReport[]) =>
  readers.map((r) => (r.config === null ? r.reason : `${r.config}: ${r.reason}`)).join('; ');

/** The Doxygen part of the report (SPEC 4.4). Empty when there is nothing to say. */
function doxygenLines(plan: Plan, mode: Mode): string[] {
  const { doxygen, held } = plan;
  const lines: string[] = [];
  const readersOf = (file: string) => doxygen.inputs.find((i) => i.file === file)?.readers ?? [];
  if (held.length > 0) {
    lines.push('', 'Doxygen input, not rewritten (Doxygen prints <picture> as text):');
    for (const file of [...new Set(held.map((h) => h.file))]) {
      const at = [...new Set(held.filter((h) => h.file === file).map((h) => h.line))];
      lines.push(
        `  ${file} (${at.length > 1 ? 'lines' : 'line'} ${at.join(', ')}): ${readerText(readersOf(file))}`,
      );
    }
    lines.push(
      `  The dark variants are still ${mode === 'write' ? 'generated' : 'made by --write'}. Leave it so, rewrite anyway with`,
      '  --allow-doxygen, or skip an image with <!-- darkreadme-ignore -->.',
    );
  }
  if (doxygen.pictures.length > 0) {
    lines.push('', 'Warning: Doxygen prints these darkreadme <picture>s as text:');
    for (const p of doxygen.pictures)
      lines.push(`  ${p.file}:${p.line}: ${p.image} (${readerText(readersOf(p.file))})`);
    lines.push(
      '  They are left as they are. Undo them by hand if the Doxygen output matters,',
      '  or run with --allow-doxygen to keep them without this warning.',
    );
  }
  const allowed = doxygen.inputs.filter(
    (input) => input.rewrite && plan.files.some((file) => file.file === input.file),
  );
  for (const input of allowed)
    lines.push(
      '',
      `Note: ${input.file} is a Doxygen input (${readerText(input.readers)});`,
      '  rewritten anyway because of --allow-doxygen. Doxygen prints <picture> as text.',
    );
  for (const note of doxygen.notes)
    lines.push(
      '',
      `Note: ${note.config} does not read ${note.files.join(', ')}. If a docs build still hands`,
      '  it to Doxygen (as a generated copy, for example), <picture> shows up there as text.',
    );
  return lines;
}

/** The end of the summary line when Doxygen inputs were left alone. */
function heldSuffix(plan: Plan): string {
  const files = new Set(plan.held.map((h) => h.file)).size;
  if (files === 0) return '';
  return ` ${plural(files, 'Doxygen input')} left as ${files === 1 ? 'it is' : 'they are'}.`;
}

/** The part of the report about files: what `--write` would do, or did. */
export function formatChanges(execution: Execution, mode: Mode): string {
  const { plan, pending, result } = execution;
  const lines: string[] = [];
  const shown = plan.variants.filter((v) => v.status !== 'current');
  const current = plan.variants.length - shown.length;
  if (shown.length > 0 || current > 0) {
    lines.push('', 'Dark variants:');
    for (const v of shown)
      lines.push(
        `  ${(v.generate ? 'generate' : 'keep').padEnd(10)}${v.variantPath}  (${STATUS_TEXT[v.status]})`,
      );
    if (current > 0) lines.push(`  ${plural(current, 'variant')} up to date`);
  }
  // After a write: the references that were rewritten, not those that were
  // planned. An edit is dropped when its variant could not be written.
  const files =
    mode === 'write' && result
      ? result.rewritten.map((done) => ({ file: done.file, edits: done.edits }))
      : plan.files;
  if (files.length > 0) {
    lines.push('', 'Markdown:');
    for (const file of files) {
      const wraps = file.edits.filter((e) => e.kind === 'wrap').length;
      const updates = file.edits.length - wraps;
      const what = [
        wraps > 0 ? `${plural(wraps, 'reference')} to <picture>` : null,
        updates > 0 ? `${plural(updates, 'srcset')} to update` : null,
      ]
        .filter(Boolean)
        .join(', ');
      lines.push(
        `  ${file.file}: ${what} (${[...new Set(file.edits.map((e) => e.line))].length > 1 ? 'lines' : 'line'} ${[...new Set(file.edits.map((e) => e.line))].join(', ')})`,
      );
    }
  }
  if (plan.unreferenced.length > 0) {
    lines.push('', 'Recorded variants no Markdown file refers to (kept, not deleted):');
    for (const path of plan.unreferenced) lines.push(`  ${path}`);
  }
  if (plan.pruned.length > 0) {
    lines.push(
      '',
      mode === 'write'
        ? 'Dropped from the record (the file is gone and no Markdown file refers to it):'
        : 'Recorded variants that are gone and that no Markdown file refers to (--write drops them from the record):',
    );
    for (const entry of plan.pruned) lines.push(`  ${entry.path}`);
  }
  if (plan.kept.length > 0) {
    // An image that was converted once and is skipped now: by another
    // version of the classifier, after its source changed, or by an option.
    // Nothing is undone on its own: the files are the user's.
    lines.push(
      '',
      'No longer converted; <picture> and dark variant are left as they are (to show the original image again, remove them by hand):',
    );
    for (const k of plan.kept) lines.push(`  ${k.file}:${k.line}: ${k.image} (${k.reason})`);
  }
  if (plan.problems.length > 0) {
    lines.push('', 'Not rewritten:');
    for (const problem of plan.problems) lines.push(`  ${problem}`);
  }
  lines.push(...doxygenLines(plan, mode));

  lines.push('');
  const generate = plan.variants.filter((v) => v.generate).length;
  const planned = plan.files.length;
  if (mode === 'write' && result) {
    if (result.errors.length > 0) {
      lines.push('Errors:');
      for (const error of result.errors) lines.push(`  ${error}`);
    }
    const done = [
      plural(result.generated.length, 'dark variant'),
      plural(result.rewritten.length, 'Markdown file'),
    ];
    const wrote = result.generated.length + result.rewritten.length + result.records.length;
    lines.push(
      (wrote > 0
        ? `Wrote ${done[0]}, rewrote ${done[1]}${result.records.length > 0 ? `, updated ${result.records.join(', ')}` : ''}.`
        : result.errors.length > 0
          ? 'Nothing was written.'
          : 'Nothing to write: everything is up to date.') + heldSuffix(plan),
    );
  } else if (mode === 'check') {
    if (pending.length === 0) lines.push(`Up to date.${heldSuffix(plan)}`);
    else {
      lines.push('Out of date:');
      for (const item of pending) lines.push(`  ${item}`);
      lines.push(
        `${plural(pending.length, 'change')} pending; run darkreadme --write.${heldSuffix(plan)}`,
      );
    }
  } else if (generate + planned === 0)
    lines.push(`Nothing to write: everything is up to date.${heldSuffix(plan)}`);
  else
    lines.push(
      `--write would generate ${plural(generate, 'dark variant')} and rewrite ${plural(planned, 'Markdown file')}.${heldSuffix(plan)}`,
    );
  return lines.join('\n') + '\n';
}

export function formatJson(
  report: Report,
  version: string,
  settings: VariantSettings,
  execution?: Execution,
  mode: Mode = 'dry-run',
): string {
  const changes = execution && {
    variants: execution.plan.variants.map((v) => ({
      source: v.sourcePath,
      variant: v.variantPath,
      status: v.status,
      generate: v.generate,
    })),
    markdown: execution.plan.files.map((file) => ({
      file: file.file,
      edits: file.edits.map((e) => ({
        line: e.line,
        kind: e.kind,
        image: e.image,
        srcset: e.srcset,
        start: e.start,
        end: e.end,
      })),
    })),
    unreferenced: execution.plan.unreferenced,
    pruned: execution.plan.pruned.map((entry) => entry.path),
    kept: execution.plan.kept,
    problems: execution.plan.problems,
    held: execution.plan.held,
    doxygen: execution.plan.doxygen,
    pending: execution.pending,
    ...(execution.result ? { result: execution.result } : {}),
  };
  return (
    JSON.stringify(
      {
        version,
        mode,
        settings,
        files: report.files,
        totals: report.totals,
        // Absolute paths are machine-specific; the report only carries relative ones.
        images: report.images.map((image) => {
          const portable: Partial<ImageReport> = { ...image };
          delete portable.absolutePath;
          return portable;
        }),
        references: execution
          ? report.references.map((ref) => {
              const held = execution.plan.held.some(
                (h) => h.file === ref.file && h.line === ref.line && h.image === ref.image,
              );
              return held ? { ...ref, held: 'doxygen-input' } : ref;
            })
          : report.references,
        ...(changes ? { changes } : {}),
      },
      null,
      2,
    ) + '\n'
  );
}
