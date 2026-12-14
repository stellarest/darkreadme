/** Terminal and JSON renderings of a dry-run report (SPEC 4.5). */

import type { ImageReport, Report } from './run.js';

export function formatText(report: Report, version: string): string {
  const lines: string[] = [];
  lines.push(`darkreadme ${version} (dry run: nothing is written)`);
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

export function formatJson(
  report: Report,
  version: string,
  settings: { bg: string; fg: string },
): string {
  return (
    JSON.stringify(
      {
        version,
        mode: 'dry-run',
        settings,
        files: report.files,
        totals: report.totals,
        // Absolute paths are machine-specific; the report only carries relative ones.
        images: report.images.map((image) => {
          const portable: Partial<ImageReport> = { ...image };
          delete portable.absolutePath;
          return portable;
        }),
        references: report.references,
      },
      null,
      2,
    ) + '\n'
  );
}
