/** Safe file writes: inside the repository only, atomic, keeping permissions. */

import { randomBytes } from 'node:crypto';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { chmod, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';

export class OutsideRepositoryError extends Error {}

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Where a write to `path` actually lands: symbolic links are followed, both
 * for the file itself and for its directories. Throws OutsideRepositoryError
 * when that place is not inside `root`.
 */
export function resolveWriteTarget(root: string, path: string): string {
  const realRoot = realpathSync(root);
  let target: string;
  try {
    lstatSync(path);
    target = realpathSync(path);
  } catch {
    target = join(realpathSync(dirname(path)), basename(path));
  }
  if (!isInside(realRoot, target))
    throw new OutsideRepositoryError(`refusing to write outside the repository: ${path}`);
  return target;
}

/**
 * Write through a temporary file in the same directory and rename it over the
 * target, so that a reader never sees a half-written file. An existing file
 * keeps its permission bits.
 */
export async function writeFileAtomic(
  root: string,
  path: string,
  data: string | Buffer,
): Promise<void> {
  const target = resolveWriteTarget(root, path);
  let mode: number | undefined;
  try {
    mode = statSync(target).mode & 0o7777;
  } catch {
    mode = undefined;
  }
  const temp = join(
    dirname(target),
    `.${basename(target)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`,
  );
  try {
    await writeFile(temp, data, { flag: 'wx', ...(mode !== undefined ? { mode } : {}) });
    if (mode !== undefined) await chmod(temp, mode); // the umask may have narrowed it
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}
