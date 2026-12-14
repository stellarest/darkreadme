import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');

export function fixture(name: string): Promise<Buffer> {
  return readFile(join(FIXTURES, name));
}

export async function fixtureText(name: string): Promise<string> {
  return (await fixture(name)).toString('utf8');
}
