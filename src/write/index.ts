/**
 * The whole pipeline for every mode: dry run, `--check` and `--write`. All
 * three build the same plan; only `--write` carries it out.
 */

import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { ClassifiedImage } from '../classify/index.js';
import { DoxygenConfigs, type DoxygenReader } from '../discover/doxygen.js';
import { createDarkTransform, DEFAULT_BG, DEFAULT_FG, type Rgb8 } from '../color/transform.js';
import { probeRaster } from '../raster/probe.js';
import {
  collectMarkdownFiles,
  repositoryRootOf,
  run,
  type ClassifiedVariant,
  type Report,
  type RunOptions,
} from '../run.js';
import { looksLikeSvg } from '../svg/transform.js';
import type { ReasonCode } from '../types.js';
import { applyPlan, type ApplyResult } from './apply.js';
import {
  contentHash,
  ENGINE_VERSIONS,
  readManifest,
  type Manifest,
  type VariantRecord,
  type VariantSettings,
} from './manifest.js';
import { buildPlan, pendingChanges, type Plan } from './plan.js';

export type Mode = 'dry-run' | 'check' | 'write';

export interface ExecuteOptions extends RunOptions {
  mode: Mode;
  /** False for `--no-rewrite`: variants and record only. */
  rewrite: boolean;
  /** Regenerate every recorded variant that is in use. */
  refresh: boolean;
  /**
   * `--allow-doxygen`: rewrite Markdown files that a Doxygen configuration
   * reads too. Default false: such files are left as they are (SPEC 4.4).
   */
  allowDoxygen?: boolean;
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

export function settingsOf(colors: { bg: Rgb8; fg: Rgb8 }, brightInk = false): VariantSettings {
  return { bg: hex(colors.bg), fg: hex(colors.fg), ...(brightInk ? { brightInk: true } : {}) };
}

/** The reasons the classifier itself gives for `convert`. */
const CLASSIFIER_REASONS: ReadonlySet<string> = new Set([
  'light-background',
  'dark-on-transparent',
]);

/**
 * The answer of the generation record for a source image, if it settles the
 * decision: the variant was generated on the classifier's own `convert`, by
 * the engine of this version, from exactly these source bytes, and it is
 * still on disk as it was written. Such an image would be classified
 * `convert` again; reading the record instead saves the analysis. With
 * `--bright-ink` the light page has no say in the decision, so a record made
 * with the other setting does not count (the colors do not matter: the
 * classifier always judges by the default ones).
 */
async function recordedDecision(
  input: Buffer,
  variantPath: string,
  record: VariantRecord,
  brightInk: boolean,
): Promise<ClassifiedImage | null> {
  const classified = record.classified;
  if (!classified || !CLASSIFIER_REASONS.has(classified.reason)) return null;
  if (!record.settings.brightInk !== !brightInk) return null;
  if (record.sourceSha256 !== contentHash(input)) return null;
  const svg = looksLikeSvg(input.subarray(0, 4096).toString('utf8'));
  if (record.engine !== (svg ? ENGINE_VERSIONS.svg : ENGINE_VERSIONS.raster)) return null;
  let format = 'svg';
  try {
    if (contentHash(await readFile(variantPath)) !== record.variantSha256) return null;
    if (!svg) format = (await probeRaster(input)).format;
  } catch {
    return null;
  }
  return {
    decision: 'convert',
    reason: classified.reason as ReasonCode,
    confidence: classified.confidence,
    detail: 'unchanged since its dark variant was generated',
    kind: svg ? 'svg' : 'raster',
    format,
  };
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
  const bySource = new Map<string, { variant: string; record: VariantRecord }>();
  for (const [root, { manifest }] of manifests) {
    for (const [key, record] of manifest.variants) {
      const variant = join(root, ...key.split('/')).normalize('NFC');
      const source = join(root, ...record.source.split('/')).normalize('NFC');
      generated.set(variant, source);
      bySource.set(source, { variant, record });
    }
  }

  // The classification makes the variant with the default colors.
  const defaultColors =
    options.colors.bg.join() === DEFAULT_BG.join() &&
    options.colors.fg.join() === DEFAULT_FG.join();
  const variants =
    options.mode === 'write' && defaultColors ? new Map<string, ClassifiedVariant>() : undefined;
  const report = await run({
    ...options,
    generated,
    recorded: async (path, input) => {
      const known = bySource.get(path.normalize('NFC'));
      return known
        ? recordedDecision(input, known.variant, known.record, options.brightInk ?? false)
        : null;
    },
    ...(variants ? { variants } : {}),
  });
  const settings = settingsOf(options.colors, options.brightInk);
  // Doxygen configurations, searched from the same root as the generation record.
  const doxygenConfigs = new DoxygenConfigs();
  const configs = new Map<string, readonly string[]>();
  const readers = new Map<string, readonly DoxygenReader[]>();
  for (const file of files) {
    const root = repositoryRootOf(file, cwd, options.root);
    if (!configs.has(root)) configs.set(root, doxygenConfigs.search(root).configs);
    readers.set(file, doxygenConfigs.readers(file, root));
  }
  const plan = buildPlan(report, {
    cwd,
    ...(options.root ? { root: options.root } : {}),
    manifests: new Map([...manifests].map(([root, state]) => [root, state.manifest])),
    settings,
    refresh: options.refresh,
    rewrite: options.rewrite,
    doxygen: { configs, readers, allow: options.allowDoxygen ?? false },
  });
  const pending = pendingChanges(plan);
  const result =
    options.mode === 'write'
      ? await applyPlan(plan, {
          cwd,
          transform: createDarkTransform(options.colors),
          brightInk: options.brightInk ?? false,
          toolVersion: options.toolVersion,
          manifests,
          ...(variants ? { variants } : {}),
        })
      : null;
  return { report, plan, pending, result };
}
