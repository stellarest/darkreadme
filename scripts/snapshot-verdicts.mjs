// Records what an engine build decides for every image of fixtures/, corpus/
// and any extra folders: decision, reason, confidence, detail, metrics and the
// SHA-256 of the dark variant of every image that converts. Two snapshots,
// one per build, are what `scripts/compare-verdicts.mjs` compares.
//
// Usage: node scripts/snapshot-verdicts.mjs <dist folder> <output.json> [<extra folder>...]
//
//   node scripts/snapshot-verdicts.mjs dist .tmp/round-11/after.json .tmp/round-11/zydis
//   node scripts/snapshot-verdicts.mjs .tmp/engine-r10/dist .tmp/round-11/before.json .tmp/round-11/zydis
//
// A build of an earlier commit is made like this:
//
//   mkdir -p .tmp/engine-r10 && git archive <commit> | tar -x -C .tmp/engine-r10
//   ln -s ../../node_modules .tmp/engine-r10/node_modules
//   (cd .tmp/engine-r10 && npx tsc -p tsconfig.build.json)

import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const IMAGE = /\.(png|jpe?g|webp|gif|svg)$/i;

const [distArg, outArg, ...extra] = process.argv.slice(2);
if (!distArg || !outArg) {
  console.error(
    'usage: node scripts/snapshot-verdicts.mjs <dist folder> <output.json> [<extra folder>...]',
  );
  process.exit(2);
}
const { classifyImage } = await import(pathToFileURL(resolve(distArg, 'index.js')).href);

function walk(dir, out = []) {
  for (const name of readdirSync(dir).sort()) {
    if (name === '.git' || name === 'node_modules') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (IMAGE.test(name)) out.push(path);
  }
  return out;
}

const folders = [join(ROOT, 'fixtures'), join(ROOT, 'corpus'), ...extra.map((f) => resolve(f))];
const images = {};
let done = 0;
for (const folder of folders) {
  for (const path of walk(folder)) {
    const input = await readFile(path);
    const result = await classifyImage(input, { variant: true });
    const { variant, ...verdict } = result;
    images[relative(ROOT, path)] = {
      ...verdict,
      ...(variant
        ? { variantSha256: createHash('sha256').update(variant.data).digest('hex') }
        : {}),
    };
    if (++done % 25 === 0) console.error(`${done} images`);
  }
}
await writeFile(resolve(outArg), JSON.stringify({ dist: distArg, images }, null, 1) + '\n');
console.error(`${done} images -> ${outArg}`);
