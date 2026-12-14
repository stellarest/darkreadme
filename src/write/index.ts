/**
 * The whole pipeline for every mode: dry run, `--check` and `--write`. All
 * three build the same plan; only `--write` carries it out.
 */

import { join, resolve } from 'node:path';
import { createDarkTransform, type Rgb8 } from '../color/transform.js';
import {
  collectMarkdownFiles,
  repositoryRootOf,
  run,
  type Report,
  type RunOptions,
} from '../run.js';
import { applyPlan, type ApplyResult } from './apply.js';
import { readManifest, type Manifest, type VariantSettings } from './manifest.js';
import { buildPlan, pendingChanges, type Plan } from './plan.js';

export type Mode = 'dry-run' | 'check' | 'write';

export interface ExecuteOptions extends RunOptions {
  mode: Mode;
  /** False for `--no-rewrite`: variants and record only. */
  rewrite: boolean;
  /** Regenerate every recorded variant that is in use. */
  refresh: boolean;
  colors: { bg: Rgb8; fg: Rgb8 };
  toolVersion: string;
}

export interface Execution {
  report: Report & { unmatched: string[] };
  plan: Plan;
  /** What `--write` would change; `--check` fails when it is not empty. */
  pending: string[];
  /** Set in write mode. */
  result: ApplyResult | null;
}

const hex = (rgb: readonly number[]) =>
  '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');

export function settingsOf(colors: { bg: Rgb8; fg: Rgb8 }): VariantSettings {
  return { bg: hex(colors.bg), fg: hex(colors.fg) };
}

export async function execute(options: ExecuteOptions): Promise<Execution> {
  const cwd = resolve(options.cwd);
  const { files } = collectMarkdownFiles(cwd, options.paths);
  const manifests = new Map<string, { manifest: Manifest; text: string | null }>();
  for (const file of files) {
    const root = repositoryRootOf(file, cwd, options.root);
    if (!manifests.has(root)) manifests.set(root, readManifest(root));
  }
  const generated = new Map<string, string>();
  for (const [root, { manifest }] of manifests) {
    for (const [key, record] of manifest.variants)
      generated.set(
        join(root, ...key.split('/')).normalize('NFC'),
        join(root, ...record.source.split('/')).normalize('NFC'),
      );
  }

  const report = await run({ ...options, generated });
  const settings = settingsOf(options.colors);
  const plan = buildPlan(report, {
    cwd,
    ...(options.root ? { root: options.root } : {}),
    manifests: new Map([...manifests].map(([root, state]) => [root, state.manifest])),
    settings,
    refresh: options.refresh,
    rewrite: options.rewrite,
  });
  const pending = pendingChanges(plan);
  const result =
    options.mode === 'write'
      ? await applyPlan(plan, {
          cwd,
          transform: createDarkTransform(options.colors),
          toolVersion: options.toolVersion,
          manifests,
        })
      : null;
  return { report, plan, pending, result };
}
