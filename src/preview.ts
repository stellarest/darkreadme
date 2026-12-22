/**
 * The --preview page (SPEC 4.5): one self-contained HTML file showing every
 * image on a white page and on the dark page, original next to variant,
 * including skipped images and why they were skipped.
 */

import { readFile } from 'node:fs/promises';
import type { DarkTransform } from './color/transform.js';
import { convertImage, MIME_TYPES } from './convert.js';
import type { ConversionOptions } from './raster/transform.js';
import type { Report } from './run.js';

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const dataUri = (data: Buffer, format: string) =>
  `data:${MIME_TYPES[format] ?? 'application/octet-stream'};base64,${data.toString('base64')}`;

const hex = (rgb: readonly number[]) =>
  '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');

export async function renderPreview(
  report: Report,
  transform: DarkTransform,
  options: ConversionOptions = {},
): Promise<string> {
  const bg = hex(transform.options.bg);
  const fg = hex(transform.options.fg);
  const rows: string[] = [];
  for (const image of report.images) {
    const label =
      `<div class="meta"><code>${escapeHtml(image.path)}</code> ` +
      `<span class="tag ${image.decision}">${image.decision}</span> <span class="reason">${escapeHtml(image.reason)}</span> ` +
      `<span class="conf">${image.confidence.toFixed(2)}</span>` +
      (image.detail ? ` <span class="detail">${escapeHtml(image.detail)}</span>` : '') +
      `</div>`;
    let original: string;
    let variant = `<div class="none">skipped: ${escapeHtml(image.reason)}</div>`;
    if (image.absolutePath && image.format && MIME_TYPES[image.format]) {
      const bytes = await readFile(image.absolutePath);
      original = `<img src="${dataUri(bytes, image.format)}" alt="">`;
      if (image.decision === 'convert') {
        try {
          const out = await convertImage(bytes, transform, options);
          variant = `<img src="${dataUri(out.data, out.format)}" alt="">`;
        } catch (error) {
          variant = `<div class="none">conversion failed: ${escapeHtml(String(error))}</div>`;
        }
      } else if (image.adopted) {
        variant = `<div class="none">uses author-made ${escapeHtml(image.adopted)}</div>`;
      }
    } else {
      original = `<div class="none">not a local image</div>`;
    }
    rows.push(
      `<section>${label}<div class="cells">` +
        `<figure class="light">${original}<figcaption>original, light page</figcaption></figure>` +
        `<figure class="dark">${original}<figcaption>original, dark page</figcaption></figure>` +
        `<figure class="dark">${variant}<figcaption>dark variant, dark page</figcaption></figure>` +
        `</div></section>`,
    );
  }
  const { totals } = report;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>darkreadme preview</title>
<style>
  body { margin: 0; padding: 24px; font: 14px/1.5 -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; background: #f6f8fa; color: #1f2328; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  p.totals { margin: 0 0 24px; color: #59636e; }
  section { margin: 0 0 24px; }
  .meta { margin-bottom: 6px; }
  .tag { padding: 1px 8px; border-radius: 10px; font-weight: 600; color: #fff; }
  .tag.convert { background: #1a7f37; }
  .tag.skip { background: #6e7781; }
  .conf, .detail { color: #59636e; }
  .cells { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  figure { margin: 0; padding: 16px; border-radius: 6px; border: 1px solid #d1d9e0; min-height: 80px; display: flex; flex-direction: column; align-items: center; justify-content: space-between; gap: 8px; }
  figure.light { background: #ffffff; color: #59636e; }
  figure.dark { background: ${bg}; color: ${fg}; border-color: #3d444d; }
  figure img { max-width: 100%; height: auto; }
  figcaption { font-size: 12px; opacity: 0.7; }
  .none { padding: 24px 0; opacity: 0.7; }
</style>
</head>
<body>
<h1>darkreadme preview</h1>
<p class="totals">${totals.images} images: ${totals.convert} to convert, ${totals.skip} skipped. Background ${bg}, foreground ${fg}. Nothing has been written to the repository.</p>
${rows.join('\n')}
</body>
</html>
`;
}
