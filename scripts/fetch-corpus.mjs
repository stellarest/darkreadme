// Downloads the local-only evaluation corpus into corpus/ (git-ignored):
// the README of a set of public repositories plus the images each README
// references by relative path, stored under their original relative paths.
// Repositories are never cloned. Nothing downloaded here may be committed.
//
// Usage: npm run corpus            (needs network access; the tool itself never does)
//        npm run corpus -- --fresh download everything again
//
// A run keeps what an earlier run downloaded (corpus/manifest.json says what
// that was) and only fetches what is missing, so the images that earlier
// evaluation rounds looked at stay byte-identical.
//
// Limits: 5 MB per image, 40 images per repository, 150 MB in total.

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findImageReferences } from '../dist/index.js';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'corpus');
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGES_PER_REPO = 40;
const MAX_TOTAL_BYTES = 150 * 1024 * 1024;
const TARGET_REPOS = 32;
const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp|gif|svg)$/i;
const TARGET_ADDITIONS = 15;
const HEADERS = { 'User-Agent': 'corpus-fetch' };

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

// Round 2A additions, chosen for the kinds of image the selective engine has
// to get right. The first TARGET_ADDITIONS that work out are kept.
const ADDITIONS = {
  'light-ui': [
    'laurent22/joplin',
    'spyder-ide/spyder',
    'jupyter/notebook',
    'marktext/marktext',
    'gradio-app/gradio',
    'tldraw/tldraw',
    'kubernetes/minikube',
    'go-gitea/gitea',
    'jupyterlab/jupyterlab',
  ],
  'charts-2': [
    'facebook/zstd',
    'microsoft/mimalloc',
    'ibireme/yyjson',
    'simdutf/simdutf',
    'karpathy/micrograd',
    'questdb/questdb',
    'google/highway',
    'fastfloat/fast_float',
  ],
  'logos-dark-text': [
    'grafana/loki',
    'thanos-io/thanos',
    'kubernetes-sigs/kind',
    'koajs/koa',
    'grafana/grafana',
    'aquasecurity/trivy',
    'goharbor/harbor',
    'pingcap/tidb',
    'rook/rook',
    'nats-io/nats-server',
    'cortexproject/cortex',
    'typesense/typesense',
  ],
  'photo-and-text': [
    'google-research/vision_transformer',
    'facebookresearch/detr',
    'microsoft/Swin-Transformer',
    'CompVis/latent-diffusion',
    'lucidrains/vit-pytorch',
    'CompVis/taming-transformers',
    'lucidrains/denoising-diffusion-pytorch',
    'karpathy/llama2.c',
    'salesforce/LAVIS',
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

/** Keep the first `target` candidates that work out, one category after another. */
async function select(candidates, target, round, budget, manifest) {
  const done = new Set(manifest.map((entry) => entry.repo));
  const queues = Object.entries(candidates).map(([category, repos]) => ({
    category,
    repos: repos.filter((repo) => !done.has(repo)),
  }));
  let kept = manifest.filter((entry) => entry.round === round && entry.status === 'ok').length;
  while (kept < target && queues.some((q) => q.repos.length > 0)) {
    for (const queue of queues) {
      if (kept >= target) break;
      // Take the next candidate of this category that works out.
      while (queue.repos.length > 0) {
        const repo = queue.repos.shift();
        const result = await fetchRepo(repo, budget);
        manifest.push({ category: queue.category, round, ...result });
        const ok = result.images.filter((i) => i.status === 'ok').length;
        console.log(
          `${result.status === 'ok' ? 'keep' : 'drop'}  ${queue.category.padEnd(15)} ${repo.padEnd(44)} ${result.status === 'ok' ? `${ok} images` : result.status}`,
        );
        if (result.status === 'ok') {
          kept++;
          break;
        }
      }
    }
  }
  return kept;
}

async function main() {
  const manifestPath = join(OUT, 'manifest.json');
  let previous = null;
  if (!process.argv.includes('--fresh')) {
    try {
      previous = JSON.parse(await readFile(manifestPath, 'utf8'));
    } catch {
      // no earlier run
    }
  }
  if (!previous) await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  const budget = { used: previous?.totalBytes ?? 0 };
  // Entries of the first corpus carry no round.
  const manifest = (previous?.repositories ?? []).map((entry) => ({
    ...entry,
    round: entry.round ?? '1',
  }));
  const base = await select(CANDIDATES, TARGET_REPOS, '1', budget, manifest);
  const added = await select(ADDITIONS, TARGET_ADDITIONS, '2a', budget, manifest);
  await writeFile(
    manifestPath,
    JSON.stringify({ totalBytes: budget.used, repositories: manifest }, null, 2) + '\n',
  );
  console.log(
    `\n${base} + ${added} repositories, ${(budget.used / 1024 / 1024).toFixed(1)} MB in ${OUT}`,
  );
}

await main();
