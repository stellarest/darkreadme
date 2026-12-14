/**
 * Carry out a plan: generate the variants, update the generation record,
 * rewrite the Markdown. Variants are written first, then the record, then the
 * Markdown, so that a Markdown file never points to a variant that was not
 * written. Each file is written atomically and only when its bytes change.
 */

import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DarkTransform } from '../color/transform.js';
import { convertImage } from '../convert.js';
import { posixRelative } from '../discover/resolve.js';
import { writeFileAtomic } from './fs.js';
import {
  contentHash,
  ENGINE_VERSIONS,
  MANIFEST_FILE,
  serializeManifest,
  type Manifest,
} from './manifest.js';
import type { Plan } from './plan.js';
import { rewriteMarkdown } from './rewrite.js';

export interface ApplyContext {
  cwd: string;
  transform: DarkTransform;
  toolVersion: string;
  /** Per repository root: the record (updated in place) and its text as read. */
  manifests: ReadonlyMap<string, { manifest: Manifest; text: string | null }>;
}

export interface ApplyResult {
  /** Paths relative to the working directory. */
  generated: string[];
  rewritten: { file: string; references: number }[];
  records: string[];
  errors: string[];
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function applyPlan(plan: Plan, context: ApplyContext): Promise<ApplyResult> {
  const result: ApplyResult = { generated: [], rewritten: [], records: [], errors: [] };
  const failed = new Set<string>();
  const changedRoots = new Set<string>();

  for (const variant of plan.variants) {
    if (!variant.generate) continue;
    const state = context.manifests.get(variant.root);
    try {
      if (!state) throw new Error('no generation record for this repository');
      const input = await readFile(variant.source);
      const out = await convertImage(input, context.transform);
      await writeFileAtomic(variant.root, variant.variant, out.data);
      state.manifest.variants.set(variant.key, {
        source: variant.sourceKey,
        sourceSha256: contentHash(input),
        variantSha256: contentHash(out.data),
        settings: { ...plan.settings },
        tool: context.toolVersion,
        engine: out.format === 'svg' ? ENGINE_VERSIONS.svg : ENGINE_VERSIONS.raster,
      });
      changedRoots.add(variant.root);
      result.generated.push(variant.variantPath);
    } catch (error) {
      failed.add(variant.variant);
      result.errors.push(`${variant.variantPath}: ${message(error)}`);
    }
  }

  for (const root of changedRoots) {
    const state = context.manifests.get(root);
    if (!state) continue;
    const text = serializeManifest(state.manifest);
    if (text === state.text) continue;
    const path = join(root, MANIFEST_FILE);
    try {
      await writeFileAtomic(root, path, text);
      state.text = text;
      result.records.push(posixRelative(context.cwd, path));
    } catch (error) {
      // Without the record the new variants would later pass for the author's.
      result.errors.push(`${posixRelative(context.cwd, path)}: ${message(error)}`);
      for (const variant of plan.variants) if (variant.root === root) failed.add(variant.variant);
    }
  }

  for (const file of plan.files) {
    const edits = file.edits.filter((edit) => !failed.has(edit.target));
    if (edits.length === 0) continue;
    try {
      if (readFileSync(file.path, 'utf8') !== file.text)
        throw new Error('changed while darkreadme was running; not rewritten');
      const { text, problems } = rewriteMarkdown(file.text, edits);
      if (problems.length > 0) throw new Error(`not rewritten: ${problems.join('; ')}`);
      if (text === file.text) continue;
      await writeFileAtomic(file.root, file.path, text);
      result.rewritten.push({ file: file.file, references: edits.length });
    } catch (error) {
      result.errors.push(`${file.file}: ${message(error)}`);
    }
  }
  return result;
}
