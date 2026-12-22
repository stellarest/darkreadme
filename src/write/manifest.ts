/**
 * The generation record (SPEC 4.4): `.darkreadme.json` at the repository root
 * lists every file darkreadme generated, so that it can tell its own files
 * from the author's, find stale variants and regenerate only what changed.
 * The file is serialized deterministically: fixed key order, variants sorted
 * by path, two-space indentation, LF line endings and a final newline.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { looksLikeSvg } from '../svg/transform.js';

export const MANIFEST_FILE = '.darkreadme.json';
export const MANIFEST_FORMAT = 1;

/**
 * Version of each conversion engine. Bump it whenever an engine change alters
 * the output bytes or may change the decision for an image. A different
 * engine version alone does not make a variant stale; `--refresh` regenerates
 * such variants. A record of the current engine version is trusted for the
 * decision as well: an image whose source and variant still match it is not
 * classified again.
 */
export const ENGINE_VERSIONS = { raster: 'raster-selective-7', svg: 'svg-selective-5' } as const;

export interface VariantSettings {
  /** Lowercase `#rrggbb`. */
  bg: string;
  fg: string;
  /**
   * Made with `--bright-ink`. Present only when it was: a record written
   * without it, by any version, stands for the default.
   */
  brightInk?: true;
}

export interface VariantRecord {
  /** Source image, repository-relative POSIX path. */
  source: string;
  /** SHA-256 of the source file (line endings normalized for SVG). */
  sourceSha256: string;
  /** SHA-256 of the variant as written, to notice later hand edits. */
  variantSha256: string;
  settings: VariantSettings;
  /** darkreadme version that generated the variant. */
  tool: string;
  /** Engine version, see ENGINE_VERSIONS. */
  engine: string;
  /**
   * The decision the variant was generated on: the reason code of `convert`
   * and its confidence. Absent in records written before it was recorded.
   */
  classified?: { reason: string; confidence: number };
}

export interface Manifest {
  /** Keyed by variant path, repository-relative POSIX, NFC. */
  variants: Map<string, VariantRecord>;
}

export class ManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestError';
  }
}

/** Repository-relative paths are stored in NFC so that they match on every platform. */
export const manifestKey = (repositoryRelativePath: string) =>
  repositoryRelativePath.normalize('NFC');

/**
 * Content hash of an image file. SVG is text, and git may check it out with
 * CRLF line endings on Windows; its hash is taken with CRLF turned into LF so
 * that a checkout does not make every SVG variant look stale or edited.
 */
export function contentHash(data: Buffer): string {
  const bytes = looksLikeSvg(data.subarray(0, 4096).toString('utf8'))
    ? Buffer.from(data.toString('latin1').replace(/\r\n/g, '\n'), 'latin1')
    : data;
  return createHash('sha256').update(bytes).digest('hex');
}

const HEX64 = /^[0-9a-f]{64}$/;
const COLOR = /^#[0-9a-f]{6}$/;

function parseRecord(key: string, value: unknown): VariantRecord {
  const fail = (what: string): never => {
    throw new ManifestError(`${MANIFEST_FILE}: entry "${key}": ${what}`);
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('not an object');
  const v = value as Record<string, unknown>;
  const str = (name: string) =>
    typeof v[name] === 'string' ? (v[name] as string) : fail(`"${name}" must be a string`);
  const settings = v.settings as Record<string, unknown> | undefined;
  if (
    typeof settings !== 'object' ||
    settings === null ||
    typeof settings.bg !== 'string' ||
    typeof settings.fg !== 'string' ||
    !COLOR.test(settings.bg) ||
    !COLOR.test(settings.fg)
  )
    fail('"settings" must hold "bg" and "fg" as #rrggbb');
  if (settings!.brightInk !== undefined && typeof settings!.brightInk !== 'boolean')
    fail('"brightInk" must be true or false');
  const record: VariantRecord = {
    source: str('source'),
    sourceSha256: str('sourceSha256'),
    variantSha256: str('variantSha256'),
    settings: {
      bg: settings!.bg as string,
      fg: settings!.fg as string,
      ...(settings!.brightInk ? { brightInk: true as const } : {}),
    },
    tool: str('tool'),
    engine: str('engine'),
  };
  if (!HEX64.test(record.sourceSha256) || !HEX64.test(record.variantSha256))
    fail('hashes must be 64 lowercase hex digits');
  if (v.classified !== undefined) {
    const c = v.classified as Record<string, unknown> | null;
    if (
      typeof c !== 'object' ||
      c === null ||
      typeof c.reason !== 'string' ||
      typeof c.confidence !== 'number' ||
      !(c.confidence >= 0 && c.confidence <= 1)
    )
      fail('"classified" must hold "reason" and a "confidence" between 0 and 1');
    record.classified = { reason: c!.reason as string, confidence: c!.confidence as number };
  }
  return record;
}

/** Parse the text of a manifest. Throws ManifestError when it is not one. */
export function parseManifest(text: string): Manifest {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new ManifestError(`${MANIFEST_FILE} is not valid JSON: ${(error as Error).message}`);
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json))
    throw new ManifestError(`${MANIFEST_FILE} must hold a JSON object`);
  const root = json as Record<string, unknown>;
  if (root.version !== MANIFEST_FORMAT)
    throw new ManifestError(
      `${MANIFEST_FILE} has format version ${JSON.stringify(root.version)}; this darkreadme reads version ${MANIFEST_FORMAT}`,
    );
  const variants = new Map<string, VariantRecord>();
  const raw = root.variants ?? {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw new ManifestError(`${MANIFEST_FILE}: "variants" must be an object`);
  for (const [key, value] of Object.entries(raw)) {
    variants.set(manifestKey(key), parseRecord(key, value));
  }
  return { variants };
}

/** Read the manifest of a repository; an absent file is an empty manifest. */
export function readManifest(root: string): { manifest: Manifest; text: string | null } {
  let text: string;
  try {
    text = readFileSync(join(root, MANIFEST_FILE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { manifest: { variants: new Map() }, text: null };
    throw error;
  }
  return { manifest: parseManifest(text), text };
}

/** Code-unit order: the same on every platform and locale. */
const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function serializeManifest(manifest: Manifest): string {
  const variants: Record<string, VariantRecord> = {};
  for (const key of [...manifest.variants.keys()].sort(byCodeUnit)) {
    const r = manifest.variants.get(key) as VariantRecord;
    // Fixed key order, independent of how the record was built.
    variants[key] = {
      source: r.source,
      sourceSha256: r.sourceSha256,
      variantSha256: r.variantSha256,
      settings: {
        bg: r.settings.bg,
        fg: r.settings.fg,
        ...(r.settings.brightInk ? { brightInk: true as const } : {}),
      },
      tool: r.tool,
      engine: r.engine,
      ...(r.classified
        ? { classified: { reason: r.classified.reason, confidence: r.classified.confidence } }
        : {}),
    };
  }
  return JSON.stringify({ version: MANIFEST_FORMAT, variants }, null, 2) + '\n';
}

export function sameSettings(a: VariantSettings, b: VariantSettings): boolean {
  return a.bg === b.bg && a.fg === b.fg && !a.brightInk === !b.brightInk;
}
