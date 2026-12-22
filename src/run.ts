/**
 * The dry-run pipeline: discover image references in Markdown files, resolve
 * and classify the images, and build a report. Reads only; writes nothing.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { classifyImage, type ClassifiedImage } from './classify/index.js';
import {
  findImageReferences,
  type CompactPicture,
  type ImageReference,
} from './discover/markdown.js';
import {
  findDarkSibling,
  findRepositoryRoot,
  posixRelative,
  resolveSource,
} from './discover/resolve.js';
import { globToRegExp, matchesAny } from './glob.js';
import type { Decision, ImageMetrics, ReasonCode } from './types.js';
import { contentHash } from './write/manifest.js';

export interface RunOptions {
  /** Directory that relative path arguments and report paths refer to. */
  cwd: string;
  /** Markdown files, directories or globs. Default: README.md in cwd. */
  paths: string[];
  /** Globs of images to convert even if the classifier would skip them. */
  include: string[];
  /** Globs of images never to convert. */
  exclude: string[];
  /** `--bright-ink`: ink on a transparent canvas need not read on a light page. */
  brightInk?: boolean;
  /** Repository root for `/absolute` image paths. Default: nearest `.git` ancestor. */
  root?: string;
  /**
   * Files darkreadme generated, from the generation record: absolute variant
   * path to absolute source path, both NFC. They are never taken for
   * author-made dark variants.
   */
  generated?: ReadonlyMap<string, string>;
  /**
   * Answers for an image from the generation record instead of classifying
   * it: given the absolute path and the bytes of a source image, the decision
   * its recorded variant was generated on, or null when the record does not
   * settle it.
   */
  recorded?: (path: string, input: Buffer) => Promise<ClassifiedImage | null>;
  /**
   * When set, the dark variant of every image that is classified `convert` is
   * put here (absolute source path to the variant and the bytes of the source
   * it was made from), so that `--write` does not convert it again.
   */
  variants?: Map<string, ClassifiedVariant>;
}

export interface ClassifiedVariant {
  data: Buffer;
  format: string;
  /** Content hash of the source bytes the variant was made from. */
  sourceSha256: string;
}

export interface ReferenceReport {
  /** Markdown file, relative to cwd. */
  file: string;
  line: number;
  column: number;
  /** Offsets of the reference in the Markdown file. */
  start: number;
  end: number;
  kind: ImageReference['kind'];
  /** URL as written. */
  src: string;
  alt: string;
  title: string | null;
  /** Key of the entry in `images` this reference belongs to. */
  image: string;
  decision: Decision;
  reason: ReasonCode;
  /** Why this particular reference is skipped, when it is not the image's own reason. */
  detail?: string;
  /**
   * The reference is the image of a `<picture>` darkreadme wrote earlier: its
   * dark source points to the variant darkreadme generated for this image or
   * to the author-made variant it adopted.
   */
  picture?: CompactPicture;
  /** The `<img>` begins an HTML block (see ImageReference.startsHtmlBlock). */
  startsHtmlBlock?: true;
}

export interface ImageReport {
  /** Image path relative to cwd, or the URL as written for non-local images. */
  path: string;
  /** Absolute path for local images. */
  absolutePath: string | null;
  decision: Decision;
  reason: ReasonCode;
  confidence: number;
  detail?: string;
  kind?: 'svg' | 'raster';
  format?: string;
  /** Author-made dark variant that would be used, relative to cwd. */
  adopted?: string;
  metrics?: ImageMetrics;
  /** Number of references to this image. */
  references: number;
}

export interface Report {
  /** Markdown files that were read, relative to cwd. */
  files: string[];
  images: ImageReport[];
  references: ReferenceReport[];
  totals: { images: number; convert: number; skip: number; byReason: Record<string, number> };
}

const MARKDOWN_EXTENSIONS = /\.(md|markdown|mdown|mkd)$/i;
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git']);

function walkMarkdown(dir: string, out: string[]): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) walkMarkdown(join(dir, entry.name), out);
    } else if (entry.isFile() && MARKDOWN_EXTENSIONS.test(entry.name))
      out.push(join(dir, entry.name));
  }
}

/** Expand path arguments to Markdown files. Unmatched arguments are returned separately. */
export function collectMarkdownFiles(
  cwd: string,
  paths: string[],
): { files: string[]; unmatched: string[] } {
  const files: string[] = [];
  const unmatched: string[] = [];
  const add = (file: string) => {
    if (!files.includes(file)) files.push(file);
  };
  let tree: string[] | null = null;
  for (const arg of paths.length > 0 ? paths : ['README.md']) {
    const absolute = resolve(cwd, arg);
    let stat;
    try {
      stat = statSync(absolute);
    } catch {
      stat = null;
    }
    if (stat?.isFile()) add(absolute);
    else if (stat?.isDirectory()) {
      const found: string[] = [];
      walkMarkdown(absolute, found);
      found.forEach(add);
      if (found.length === 0) unmatched.push(arg);
    } else {
      if (tree === null) {
        tree = [];
        walkMarkdown(cwd, tree);
      }
      const pattern = globToRegExp(arg);
      const found = tree.filter((file) => pattern.test(posixRelative(cwd, file)));
      found.forEach(add);
      if (found.length === 0) unmatched.push(arg);
    }
  }
  return { files, unmatched };
}

/** Reasons that are the classifier's judgment and that --include may override. */
const OVERRIDABLE: ReadonlySet<ReasonCode> = new Set([
  'photo',
  'already-dark',
  'theme-neutral',
  'mixed-content',
  'uncertain',
]);

/** Repository root that a Markdown file's `/absolute` image paths refer to. */
export function repositoryRootOf(file: string, cwd: string, root?: string): string {
  return root ? resolve(root) : (findRepositoryRoot(dirname(file)) ?? resolve(cwd));
}

export async function run(options: RunOptions): Promise<Report & { unmatched: string[] }> {
  const cwd = resolve(options.cwd);
  const { files, unmatched } = collectMarkdownFiles(cwd, options.paths);
  const include = options.include.map(globToRegExp);
  const exclude = options.exclude.map(globToRegExp);
  const generated = options.generated ?? new Map<string, string>();
  const isGenerated = (path: string) => generated.has(path.normalize('NFC'));

  const images = new Map<string, ImageReport>();
  const references: ReferenceReport[] = [];
  const classified = new Map<string, Promise<ClassifiedImage>>();
  const classify = (path: string) => {
    let pending = classified.get(path);
    if (!pending) {
      pending = readFile(path).then(
        async (input): Promise<ClassifiedImage> => {
          const known = await options.recorded?.(path, input);
          if (known) return known;
          const { variant, ...result } = await classifyImage(input, {
            variant: options.variants !== undefined,
            brightInk: options.brightInk ?? false,
          });
          if (variant)
            options.variants?.set(path, { ...variant, sourceSha256: contentHash(input) });
          return result;
        },
        (): ClassifiedImage => ({
          decision: 'skip',
          reason: 'unsupported',
          confidence: 1,
          detail: 'unreadable',
        }),
      );
      classified.set(path, pending);
    }
    return pending;
  };

  for (const file of files) {
    const markdown = readFileSync(file, 'utf8');
    const root = repositoryRootOf(file, cwd, options.root);
    for (const ref of findImageReferences(markdown)) {
      const source = resolveSource(ref.src, file, root);
      const key = source.type === 'local' ? source.path : ref.src;
      let image = images.get(key);
      if (!image) {
        image = await describeImage(source, ref.src, key);
        images.set(key, image);
      }
      image.references++;

      // A <picture> darkreadme wrote is not "already themed": it is ours to keep up to date.
      let picture: CompactPicture | undefined;
      if (
        ref.compactPicture &&
        ref.inThemedPicture &&
        source.type === 'local' &&
        source.themeFragment === null
      ) {
        const dark = resolveSource(ref.compactPicture.srcset, file, root);
        const darkPath =
          dark.type === 'local' || dark.type === 'missing' ? dark.path.normalize('NFC') : null;
        if (
          darkPath !== null &&
          (generated.get(darkPath) === source.path.normalize('NFC') ||
            findDarkSibling(source.path, isGenerated)?.normalize('NFC') === darkPath)
        )
          picture = ref.compactPicture;
      }

      // Reference-level overrides: this particular mention is already themed
      // or opted out, whatever the image itself is.
      let decision = image.decision;
      let reason = image.reason;
      let detail: string | undefined;
      // In darkreadme's own <picture>, the image's decision stands.
      if (!picture && (ref.inThemedPicture || source.themeFragment !== null))
        [decision, reason] = ['skip', 'already-themed'];
      else if (ref.ignored) [decision, reason] = ['skip', 'excluded'];
      else if (!picture && ref.inPicture && (decision === 'convert' || reason === 'adopted'))
        // A <picture> cannot be nested in another one.
        [decision, reason, detail] = ['skip', 'unsupported', 'inside a <picture> element'];
      references.push({
        file: posixRelative(cwd, file),
        line: ref.line,
        column: ref.column,
        start: ref.start,
        end: ref.end,
        kind: ref.kind,
        src: ref.src,
        alt: ref.alt,
        title: ref.title,
        image: image.path,
        decision,
        reason,
        ...(detail ? { detail } : {}),
        ...(picture ? { picture } : {}),
        ...(ref.startsHtmlBlock ? { startsHtmlBlock: true as const } : {}),
      });
    }
  }

  async function describeImage(
    source: ReturnType<typeof resolveSource>,
    src: string,
    key: string,
  ): Promise<ImageReport> {
    const unsupported = (detail: string): ImageReport => ({
      path: src,
      absolutePath: null,
      decision: 'skip',
      reason: 'unsupported',
      confidence: 1,
      detail,
      references: 0,
    });
    if (source.type === 'remote') return unsupported('remote');
    if (source.type === 'data')
      return { ...unsupported('data URI'), path: `${src.slice(0, 40)}...` };
    if (source.type === 'empty') return unsupported('empty src');
    if (source.type === 'missing') return unsupported('missing');
    if (source.type === 'outside-root') return unsupported('outside the repository');

    const path = posixRelative(cwd, key);
    const rootRelative = posixRelative(
      options.root ? resolve(options.root) : (findRepositoryRoot(dirname(key)) ?? cwd),
      key,
    );
    const matches = (patterns: RegExp[]) =>
      matchesAny(path, patterns) || matchesAny(rootRelative, patterns);
    const report: ImageReport = {
      path,
      absolutePath: key,
      decision: 'skip',
      reason: 'uncertain',
      confidence: 0,
      references: 0,
    };

    if (matches(exclude))
      return { ...report, reason: 'excluded', confidence: 1, detail: 'matches --exclude' };
    if (isGenerated(key))
      return {
        ...report,
        reason: 'already-themed',
        confidence: 1,
        detail: 'a dark variant generated by darkreadme',
      };

    const result = await classify(key);
    Object.assign(report, result);

    // An author-made dark variant beats anything we could generate, as long
    // as it is not itself a light-mode image with "dark" in its name.
    if (result.reason !== 'unsupported' && result.reason !== 'already-themed') {
      const sibling = findDarkSibling(key, isGenerated);
      if (sibling) {
        const siblingResult = await classify(sibling);
        if (siblingResult.decision !== 'convert') {
          return {
            ...report,
            decision: 'skip',
            reason: 'adopted',
            confidence: 1,
            detail: 'author-made dark variant found',
            adopted: posixRelative(cwd, sibling),
          };
        }
        report.detail = `${report.detail ? `${report.detail}; ` : ''}sibling ${posixRelative(dirname(key), sibling)} looks like a light-mode image, not adopted`;
      }
    }

    if (report.decision === 'skip' && OVERRIDABLE.has(report.reason) && matches(include)) {
      const was = `${report.reason} (${report.confidence})`;
      return {
        ...report,
        decision: 'convert',
        reason: 'forced',
        detail: `matches --include; classifier said skip: ${was}`,
      };
    }
    return report;
  }

  // An image whose every reference is themed or ignored is reported that way.
  const list = [...images.values()];
  for (const image of list) {
    const own = references.filter((r) => r.image === image.path);
    if (
      own.length > 0 &&
      own.every((r) => r.reason === 'already-themed') &&
      image.reason !== 'already-themed'
    ) {
      Object.assign(image, {
        decision: 'skip',
        reason: 'already-themed',
        confidence: 1,
        detail: 'every reference is already themed (<picture> or #gh-*-mode-only)',
      });
    } else if (
      own.length > 0 &&
      own.every((r) => r.reason === 'excluded' || r.reason === 'already-themed') &&
      image.reason !== 'excluded' &&
      image.reason !== 'already-themed'
    ) {
      Object.assign(image, {
        decision: 'skip',
        reason: 'excluded',
        confidence: 1,
        detail: 'darkreadme-ignore comment',
      });
    } else if (
      own.length > 0 &&
      image.decision === 'convert' &&
      own.every((r) => r.decision === 'skip')
    ) {
      Object.assign(image, {
        decision: 'skip',
        reason: own[0]!.reason,
        detail: own[0]!.detail ?? 'no reference can use a dark variant',
      });
    }
  }

  const byReason: Record<string, number> = {};
  for (const image of list) byReason[image.reason] = (byReason[image.reason] ?? 0) + 1;
  return {
    files: files.map((file) => posixRelative(cwd, file)),
    images: list,
    references,
    totals: {
      images: list.length,
      convert: list.filter((i) => i.decision === 'convert').length,
      skip: list.filter((i) => i.decision === 'skip').length,
      byReason,
    },
    unmatched,
  };
}
