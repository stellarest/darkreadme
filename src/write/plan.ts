/**
 * What `--write` would do, worked out without changing anything: which dark
 * variants to generate or regenerate, and which bytes of which Markdown file
 * to replace. The dry run reports this plan, `--check` fails on it and
 * `--write` carries it out.
 */

import { lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { DoxygenReader } from '../discover/doxygen.js';
import { posixRelative, resolveSource } from '../discover/resolve.js';
import { repositoryRootOf, type ImageReport, type Report } from '../run.js';
import {
  contentHash,
  manifestKey,
  sameSettings,
  type Manifest,
  type VariantRecord,
  type VariantSettings,
} from './manifest.js';
import {
  blockBreakAt,
  buildImg,
  buildPicture,
  escapeAttribute,
  generatedVariantUrl,
  siblingVariantUrl,
  srcsetUrl,
  variantFileName,
  type Edit,
} from './rewrite.js';

/**
 * - `new`: no variant yet. `missing`: recorded, but the file is gone.
 * - `stale-source` / `stale-settings`: the source or `--bg`/`--fg`/`--bright-ink`
 *   changed.
 * - `refresh`: up to date, regenerated because of `--refresh`.
 * - `current`: up to date.
 * - `modified`: the variant was edited after darkreadme wrote it; left alone.
 * - `blocked`: a file of that name exists that darkreadme did not write.
 */
export type VariantStatus =
  | 'new'
  | 'missing'
  | 'stale-source'
  | 'stale-settings'
  | 'refresh'
  | 'current'
  | 'modified'
  | 'blocked';

const GENERATE: ReadonlySet<VariantStatus> = new Set([
  'new',
  'missing',
  'stale-source',
  'stale-settings',
  'refresh',
]);

export interface VariantPlan {
  /** Absolute paths. */
  source: string;
  variant: string;
  root: string;
  /** Repository-relative POSIX paths (NFC), as in the generation record. */
  sourceKey: string;
  key: string;
  /** Paths relative to the working directory, for reports. */
  sourcePath: string;
  variantPath: string;
  kind: ImageReport['kind'];
  status: VariantStatus;
  generate: boolean;
  /** The current record, if any. */
  record?: VariantRecord;
  /** The decision the variant is generated on: reason code and confidence. */
  classified: { reason: string; confidence: number };
}

export interface PlannedEdit extends Edit {
  line: number;
  /** Source image, relative to the working directory. */
  image: string;
  /** Absolute path of the dark image the reference will point to. */
  target: string;
}

export interface FilePlan {
  /** Relative to the working directory. */
  file: string;
  path: string;
  root: string;
  text: string;
  edits: PlannedEdit[];
}

export interface Plan {
  settings: VariantSettings;
  rewrite: boolean;
  variants: VariantPlan[];
  /** Markdown files with at least one edit. */
  files: FilePlan[];
  /** Recorded variants that no processed Markdown file refers to. Never deleted. */
  unreferenced: string[];
  /**
   * Entries of the generation record that `--write` drops: the variant file
   * is gone and no processed Markdown file refers to it.
   */
  pruned: { root: string; key: string; path: string }[];
  /** darkreadme `<picture>`s left as they are because their image is now skipped. */
  kept: { file: string; line: number; image: string; reason: string }[];
  /** References that cannot be rewritten, with the reason. */
  problems: string[];
  /**
   * References left as they are because their Markdown file is a Doxygen
   * input (SPEC 4.4). They are not pending changes: `--check` passes them.
   */
  held: HeldReference[];
  doxygen: DoxygenPlan;
}

export interface HeldReference {
  file: string;
  line: number;
  image: string;
  /** What the rewrite would have been. */
  kind: Edit['kind'];
  reason: 'doxygen-input';
}

export interface DoxygenReaderReport {
  /** Relative to the working directory; null when the search for configurations stopped early. */
  config: string | null;
  reason: string;
}

export interface DoxygenPlan {
  /** Configuration files found in the repositories worked in, relative to the working directory. */
  configs: string[];
  /** Processed Markdown files that a configuration reads. */
  inputs: {
    file: string;
    readers: DoxygenReaderReport[];
    /** True with `--allow-doxygen`: rewritten like any other file. */
    rewrite: boolean;
  }[];
  /** darkreadme `<picture>`s already in a Doxygen input (left as they are). */
  pictures: { file: string; line: number; image: string }[];
  /** Configurations that do not read a Markdown file that is being rewritten. */
  notes: { config: string; files: string[] }[];
}

export interface PlanOptions {
  cwd: string;
  root?: string;
  manifests: ReadonlyMap<string, Manifest>;
  settings: VariantSettings;
  /** Regenerate every recorded variant that is still in use. */
  refresh: boolean;
  /** Rewrite Markdown (false for `--no-rewrite`). */
  rewrite: boolean;
  /** Doxygen configurations: what reads each processed Markdown file (absolute paths). */
  doxygen?: {
    /** Absolute paths of the configuration files found, per repository root. */
    configs: ReadonlyMap<string, readonly string[]>;
    /** Absolute Markdown path to the configurations that read it. */
    readers: ReadonlyMap<string, readonly DoxygenReader[]>;
    /** `--allow-doxygen`: rewrite Doxygen inputs too. */
    allow: boolean;
  };
}

function lstatKind(path: string): 'file' | 'other' | null {
  try {
    const stat = lstatSync(path);
    return stat.isFile() ? 'file' : 'other';
  } catch {
    return null;
  }
}

export function buildPlan(report: Report, options: PlanOptions): Plan {
  const cwd = resolve(options.cwd);
  const images = new Map(report.images.map((image) => [image.path, image]));
  const variants = new Map<string, VariantPlan>();
  const files = new Map<string, FilePlan>();
  const kept: Plan['kept'] = [];
  const problems: string[] = [];
  const held: HeldReference[] = [];
  const pictures: DoxygenPlan['pictures'] = [];
  const referenced = new Set<string>(); // `${root}\0${key}`
  const doxygen = options.doxygen;
  const readersOf = (path: string) => doxygen?.readers.get(path) ?? [];
  /** A Doxygen input that is not rewritten. */
  const holds = (path: string) => !doxygen?.allow && readersOf(path).length > 0;

  const variantPlan = (image: ImageReport, root: string): VariantPlan => {
    const source = image.absolutePath as string;
    const existing = variants.get(source);
    if (existing) return existing;
    const variant = join(dirname(source), variantFileName(basename(source)));
    const key = manifestKey(posixRelative(root, variant));
    const sourceKey = manifestKey(posixRelative(root, source));
    const record = options.manifests.get(root)?.variants.get(key);
    const onDisk = lstatKind(variant);
    let status: VariantStatus;
    if (!record) status = onDisk === null ? 'new' : 'blocked';
    else if (onDisk === null) status = 'missing';
    else if (onDisk !== 'file' || contentHash(readFileSync(variant)) !== record.variantSha256)
      status = 'modified';
    else if (
      record.source !== sourceKey ||
      record.sourceSha256 !== contentHash(readFileSync(source))
    )
      status = 'stale-source';
    else if (!sameSettings(record.settings, options.settings)) status = 'stale-settings';
    else if (options.refresh) status = 'refresh';
    else status = 'current';
    const plan: VariantPlan = {
      source,
      variant,
      root,
      sourceKey,
      key,
      sourcePath: posixRelative(cwd, source),
      variantPath: posixRelative(cwd, variant),
      kind: image.kind,
      status,
      generate: GENERATE.has(status),
      ...(record ? { record } : {}),
      classified: { reason: image.reason, confidence: image.confidence },
    };
    variants.set(source, plan);
    referenced.add(`${root}\0${key}`);
    return plan;
  };

  const filePlan = (path: string, root: string): FilePlan => {
    let plan = files.get(path);
    if (!plan) {
      plan = {
        file: posixRelative(cwd, path),
        path,
        root,
        text: readFileSync(path, 'utf8'),
        edits: [],
      };
      files.set(path, plan);
    }
    return plan;
  };

  for (const ref of report.references) {
    const path = resolve(cwd, ref.file);
    const root = repositoryRootOf(path, cwd, options.root);
    const image = images.get(ref.image);
    if (ref.picture && holds(path))
      pictures.push({ file: ref.file, line: ref.line, image: ref.image });
    // The dark image a darkreadme <picture> points to now: still in use
    // unless the srcset is about to change.
    let pointsTo: string | null = null;
    if (ref.picture) {
      const dark = resolveSource(ref.picture.srcset, path, root);
      if (dark.type === 'local' || dark.type === 'missing')
        pointsTo = `${root}\0${manifestKey(posixRelative(root, dark.path))}`;
    }
    const keepsPointing = () => {
      if (pointsTo !== null) referenced.add(pointsTo);
    };
    if (!image?.absolutePath) {
      keepsPointing();
      continue;
    }

    let target: string;
    let srcset: string;
    if (ref.decision === 'skip' && ref.reason === 'adopted' && image.adopted) {
      target = resolve(cwd, image.adopted);
      srcset = srcsetUrl(siblingVariantUrl(ref.src, basename(target)));
    } else if (ref.decision === 'convert') {
      const variant = variantPlan(image, root);
      if (variant.status === 'blocked') {
        keepsPointing();
        continue;
      }
      target = variant.variant;
      srcset = srcsetUrl(generatedVariantUrl(ref.src));
    } else {
      if (ref.picture)
        kept.push({ file: ref.file, line: ref.line, image: ref.image, reason: ref.reason });
      keepsPointing();
      continue;
    }
    if (!options.rewrite || (ref.picture && ref.picture.srcset === srcset)) {
      keepsPointing();
      continue;
    }
    if (holds(path)) {
      held.push({
        file: ref.file,
        line: ref.line,
        image: ref.image,
        kind: ref.picture ? 'srcset' : 'wrap',
        reason: 'doxygen-input',
      });
      keepsPointing();
      continue;
    }

    const file = filePlan(path, root);
    const common = { line: ref.line, image: ref.image, target, srcset };
    if (ref.picture) {
      file.edits.push({
        ...common,
        start: ref.picture.srcsetStart,
        end: ref.picture.srcsetEnd,
        text: escapeAttribute(srcset),
        kind: 'srcset',
      });
    } else {
      const img =
        ref.kind === 'html'
          ? file.text.slice(ref.start, ref.end) // kept verbatim: width, align and the rest survive
          : buildImg(ref.src, ref.alt, ref.title);
      file.edits.push({
        ...common,
        start: ref.start,
        end: ref.end,
        text: buildPicture(
          srcset,
          img,
          ref.startsHtmlBlock ? blockBreakAt(file.text, ref.start) : '',
        ),
        kind: 'wrap',
      });
    }
  }

  // Overlapping references (an image inside the alt text of another) cannot
  // both be replaced; neither is.
  for (const file of files.values()) {
    const sorted = [...file.edits].sort((a, b) => a.start - b.start);
    const drop = new Set<PlannedEdit>();
    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i - 1] as PlannedEdit;
      const b = sorted[i] as PlannedEdit;
      if (b.start < a.end) {
        drop.add(a);
        drop.add(b);
      }
    }
    for (const edit of drop)
      problems.push(`${file.file}:${edit.line}: overlaps another image reference; not rewritten`);
    file.edits = sorted.filter((edit) => !drop.has(edit));
  }

  for (const variant of variants.values()) {
    if (variant.status === 'blocked')
      problems.push(
        `${variant.variantPath} exists and was not made by darkreadme; not overwritten, ${variant.sourcePath} left as it is`,
      );
  }

  const unreferenced: string[] = [];
  const pruned: Plan['pruned'] = [];
  for (const [root, manifest] of options.manifests) {
    for (const key of manifest.variants.keys()) {
      if (referenced.has(`${root}\0${key}`)) continue;
      const file = join(root, ...key.split('/'));
      const path = posixRelative(cwd, file);
      // Nothing is left of it but the entry: that goes too.
      if (lstatKind(file) === null) pruned.push({ root, key, path });
      else unreferenced.push(path);
    }
  }

  const rewritten = [...files.values()].filter((file) => file.edits.length > 0);
  const relativeConfig = (config: string | null) =>
    config === null ? null : posixRelative(cwd, config);
  const inputs: DoxygenPlan['inputs'] = [];
  for (const file of report.files) {
    const readers = readersOf(resolve(cwd, file));
    if (readers.length > 0)
      inputs.push({
        file,
        readers: readers.map((r) => ({ config: relativeConfig(r.config), reason: r.reason })),
        rewrite: doxygen?.allow ?? false,
      });
  }
  const notes: DoxygenPlan['notes'] = [];
  for (const [root, configs] of doxygen?.configs ?? []) {
    for (const config of configs) {
      const unread = rewritten
        .filter((file) => file.root === root)
        .filter((file) => !readersOf(file.path).some((r) => r.config === config))
        .map((file) => file.file);
      if (unread.length > 0) notes.push({ config: posixRelative(cwd, config), files: unread });
    }
  }
  const allConfigs = [...(doxygen?.configs.values() ?? [])]
    .flat()
    .map((config) => posixRelative(cwd, config));

  return {
    settings: options.settings,
    rewrite: options.rewrite,
    variants: [...variants.values()],
    files: rewritten,
    unreferenced: unreferenced.sort(),
    pruned: pruned.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    kept,
    problems,
    held,
    doxygen: { configs: [...new Set(allConfigs)].sort(), inputs, pictures, notes },
  };
}

/** What `--write` would change: the reasons `--check` fails. Empty when up to date. */
export function pendingChanges(plan: Plan): string[] {
  const out: string[] = [];
  const why: Partial<Record<VariantStatus, string>> = {
    new: 'no dark variant yet',
    missing: 'dark variant recorded but missing',
    'stale-source': 'dark variant is stale: the source image changed',
    'stale-settings': 'dark variant is stale: made with other --bg/--fg/--bright-ink',
    refresh: 'dark variant would be regenerated (--refresh)',
  };
  for (const variant of plan.variants)
    if (variant.generate) out.push(`${variant.variantPath}: ${why[variant.status]}`);
  for (const file of plan.files)
    for (const edit of file.edits)
      out.push(
        `${file.file}:${edit.line}: ${edit.kind === 'wrap' ? 'reference to' : '<picture> for'} ${edit.image} not up to date`,
      );
  return out;
}
