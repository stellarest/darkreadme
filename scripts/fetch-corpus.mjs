// Downloads the local-only evaluation corpus into corpus/ (git-ignored):
// the README of a set of public repositories plus the images each README
// references by relative path, stored under their original relative paths.
// Repositories are never cloned. Nothing downloaded here may be committed.
//
// Usage: npm run corpus            (needs network access; the tool itself never does)
//
// Limits: 5 MB per image, 40 images per repository, 150 MB in total.

import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findImageReferences } from '../dist/index.js';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'corpus');
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGES_PER_REPO = 40;
const MAX_TOTAL_BYTES = 150 * 1024 * 1024;
const TARGET_REPOS = 32;
const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp|gif|svg)$/i;
const HEADERS = { 'User-Agent': 'darkreadme-corpus-fetch' };

// Candidates by the kind of image their README is known or expected to use.
// The script keeps the first TARGET_REPOS that actually reference local
// images, taking one category after another so the mix stays even.
const CANDIDATES = {
  diagrams: [
    'donnemartin/system-design-primer',
    'prometheus/prometheus',
    'openai/whisper',
    'tikv/tikv',
    'dapr/dapr',
    'traefik/traefik',
    'openai/CLIP',
    'cockroachdb/cockroach',
    'apache/airflow',
    'facebookresearch/segment-anything',
    'vitessio/vitess',
    'jaegertracing/jaeger',
    'temporalio/temporal',
    'ray-project/ray',
    'grpc/grpc',
    'etcd-io/etcd',
  ],
  charts: [
    'karpathy/nanoGPT',
    'sharkdp/hyperfine',
    'microsoft/LightGBM',
    'simdjson/simdjson',
    'facebookresearch/faiss',
    'tokio-rs/tokio',
    'BurntSushi/ripgrep',
    'google/benchmark',
    'pola-rs/polars',
    'duckdb/duckdb',
  ],
  screenshots: [
    'sharkdp/bat',
    'junegunn/fzf',
    'AUTOMATIC1111/stable-diffusion-webui',
    'dandavison/delta',
    'ajeetdsouza/zoxide',
    'aristocratos/btop',
    'ClementTsang/bottom',
    'helix-editor/helix',
    'jesseduffield/lazygit',
    'home-assistant/core',
    'microsoft/terminal',
    'nushell/nushell',
    'httpie/cli',
    'charmbracelet/glow',
  ],
  logos: [
    'numpy/numpy',
    'psf/black',
    'godotengine/godot',
    'chalk/chalk',
    'pallets/flask',
    'sindresorhus/awesome',
    'moby/moby',
    'yargs/yargs',
    'nestjs/nest',
    'pandas-dev/pandas',
    'expressjs/express',
    'jestjs/jest',
    'docker/compose',
    'tmux/tmux',
  ],
  photos: [
    'CompVis/stable-diffusion',
    'lllyasviel/ControlNet',
    'pmndrs/zustand',
    'facebookresearch/detectron2',
    'karpathy/minGPT',
    'NVlabs/stylegan3',
    'ultralytics/ultralytics',
    'opencv/opencv',
    'tensorflow/models',
  ],
  themed: [
    'tailwindlabs/tailwindcss',
    'astral-sh/uv',
    'cypress-io/cypress',
    'bevyengine/bevy',
    'cilium/cilium',
    'nuxt/nuxt',
    'vitejs/vite',
    'sveltejs/svelte',
    'withastro/astro',
    'supabase/supabase',
  ],
};

const raw = (repo, path) =>
  `https://raw.githubusercontent.com/${repo}/HEAD/${path.split('/').map(encodeURIComponent).join('/')}`;

async function get(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { headers: HEADERS, redirect: 'follow' });
      if (response.status === 404) return null;
      if (response.ok) return response;
      if (response.status < 500 && response.status !== 429) return null;
    } catch {
      // network hiccup: retry
    }
    await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
  }
  return null;
}

/** Relative image path a README reference points at, or null if it is not a local file. */
function localPath(src) {
  let url = src.trim();
  if (url === '' || /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')) return null;
  url = url.split('#')[0].split('?')[0];
  let decoded;
  try {
    decoded = url.split('/').map(decodeURIComponent).join('/');
  } catch {
    decoded = url;
  }
  const normalized = posix.normalize(decoded.replace(/^\/+/, ''));
  if (normalized === '.' || normalized.startsWith('..')) return null;
  return IMAGE_EXTENSIONS.test(normalized) ? normalized : null;
}

async function fetchRepo(repo, budget) {
  let readme = null;
  for (const name of ['README.md', 'readme.md', 'Readme.md', 'README.markdown']) {
    const response = await get(raw(repo, name));
    if (response) {
      readme = await response.text();
      break;
    }
  }
  if (readme === null) return { repo, status: 'no README.md', images: [] };

  const paths = [
    ...new Set(
      findImageReferences(readme)
        .map((ref) => localPath(ref.src))
        .filter(Boolean),
    ),
  ];
  if (paths.length === 0) return { repo, status: 'no local images', images: [] };

  const dir = join(OUT, repo.replace('/', '__'));
  const images = [];
  for (const path of paths) {
    if (images.filter((i) => i.status === 'ok').length >= MAX_IMAGES_PER_REPO) {
      images.push({ path, status: 'skipped: per-repository limit' });
      continue;
    }
    const response = await get(raw(repo, path));
    if (!response) {
      images.push({ path, status: 'not found' });
      continue;
    }
    const declared = Number(response.headers.get('content-length') ?? 0);
    if (declared > MAX_IMAGE_BYTES) {
      images.push({ path, status: `skipped: ${declared} bytes is over 5 MB` });
      continue;
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_IMAGE_BYTES) {
      images.push({ path, status: `skipped: ${bytes.length} bytes is over 5 MB` });
      continue;
    }
    if (bytes.subarray(0, 40).toString('latin1').startsWith('version https://git-lfs')) {
      images.push({ path, status: 'skipped: Git LFS pointer' });
      continue;
    }
    if (budget.used + bytes.length > MAX_TOTAL_BYTES) {
      images.push({ path, status: 'skipped: total size limit' });
      continue;
    }
    budget.used += bytes.length;
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), bytes);
    images.push({ path, status: 'ok', bytes: bytes.length });
  }
  if (!images.some((i) => i.status === 'ok'))
    return { repo, status: 'no local images could be downloaded', images };

  await writeFile(join(dir, 'README.md'), readme);
  // Marks the directory as a repository root, so "/docs/x.png" style paths in
  // the README resolve inside it rather than against this repository.
  await mkdir(join(dir, '.git'), { recursive: true });
  return { repo, status: 'ok', images };
}

async function main() {
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  const queues = Object.entries(CANDIDATES).map(([category, repos]) => ({
    category,
    repos: [...repos],
  }));
  const budget = { used: 0 };
  const manifest = [];
  let kept = 0;
  while (kept < TARGET_REPOS && queues.some((q) => q.repos.length > 0)) {
    for (const queue of queues) {
      if (kept >= TARGET_REPOS) break;
      // Take the next candidate of this category that works out.
      while (queue.repos.length > 0) {
        const repo = queue.repos.shift();
        const result = await fetchRepo(repo, budget);
        manifest.push({ category: queue.category, ...result });
        const ok = result.images.filter((i) => i.status === 'ok').length;
        console.log(
          `${result.status === 'ok' ? 'keep' : 'drop'}  ${queue.category.padEnd(12)} ${repo.padEnd(44)} ${result.status === 'ok' ? `${ok} images` : result.status}`,
        );
        if (result.status === 'ok') {
          kept++;
          break;
        }
      }
    }
  }
  await writeFile(
    join(OUT, 'manifest.json'),
    JSON.stringify({ totalBytes: budget.used, repositories: manifest }, null, 2) + '\n',
  );
  console.log(`\n${kept} repositories, ${(budget.used / 1024 / 1024).toFixed(1)} MB in ${OUT}`);
}

await main();
