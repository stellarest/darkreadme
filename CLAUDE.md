# darkreadme — agent guide

darkreadme is an open-source CLI (later also a GitHub Action) that generates
dark-mode variants of the images referenced by a repository's Markdown and
rewrites the Markdown to `<picture>` elements, so GitHub shows the right image
for each theme.

The full specification is `docs/SPEC.md`. Read it before changing behavior.

## Ground rules

- Everything in the repository (code, comments, commit messages, docs) is in English.
- The product principles in SPEC §2 override convenience: never make an image
  worse, skip when unsure, idempotent, minimal diffs, deterministic and offline.
- The tool itself uses no network access, telemetry, ML models or API keys.
- Do not add a dependency when about 50 lines of code would do. Justify every
  runtime dependency in the commit message that adds it.
- Every behavior has a test. Never weaken, skip or delete a test to get a green
  run: fix the code, or report the failure.
- Never `git push`, publish to npm, or create remote repositories or releases
  unless the current task explicitly says so.
- Stay inside this repository folder. No global installs.
- Small commits, Conventional Commits style.

## Working protocol

If `notes/PROTOCOL.md` exists locally (the `notes/` folder is git-ignored),
follow it. It defines how work rounds are assigned and reported.

## Commands

Node.js 20 or newer. Everything runs from the repository root.

- `npm install` — install dependencies (local only).
- `npm run build` — compile `src/` to `dist/` with `tsc`.
- `npm test` — run the vitest suite (`test/**/*.test.ts`); no build needed.
- `npm run lint` — ESLint plus a Prettier check. `npm run format` fixes formatting.
- `npm run typecheck` — type-check `src/` and `test/` without emitting.
- `node dist/cli.js [paths...]` — run the CLI after a build: dry run by default;
  `--write` generates variants and rewrites Markdown, `--check` exits 1 when
  something is out of date, `--no-rewrite` and `--refresh` as in `--help`.
  Never run `--write` on `corpus/`. On this repository, run it only as
  `node dist/cli.js --write README.md`, after `npm run demo`: the README uses
  darkreadme for its own images, and CI runs `node dist/cli.js --check`.
- `npm run fixtures` — regenerate `fixtures/` (only when a fixture changes; output
  depends on the fonts of the machine, so commit the result).
- `npm run demo` — regenerate the README images in `docs/images/` from
  `scripts/make-demo.mjs` (fails if an image does not get the decision the
  README describes; font-dependent, so commit the result).
- `npm run corpus` — download the local-only evaluation corpus into `corpus/`
  (needs network; never commit the downloads). Incremental: what an earlier
  run fetched is kept; `-- --fresh` downloads everything again.
- `npm run review -- <round> [<previous round>]` — build contact sheets, zoom
  sheets, `results.json` and `summary.md` under `notes/review/<round>/` from
  `fixtures/` and `corpus/` (default: `round-3a round-2a`). The sheets compare
  with the previous round's engine, loaded from `.tmp/engine-2a/dist` for
  `round-2a` (a build of that round's last commit; the script's header shows
  how to make it) or from the folder named by `DARKREADME_PREVIOUS_ENGINE`.
- `node scripts/snapshot-verdicts.mjs <dist> <out.json> [<folder>...]` — record
  what a build decides for every image of `fixtures/`, `corpus/` and the
  given folders, with the hash of each variant (its header shows how to build
  an earlier commit).
- `node scripts/compare-verdicts.mjs <before.json> <after.json> <earlier dist> <this dist> <out folder>` —
  compare two such snapshots: every changed verdict with a sheet, and whether
  the variants of unchanged verdicts are byte-identical.
- `npm run write-corpus -- [<round>]` — copy every corpus repository to
  `.tmp/<round>/`, run `--write` twice and `--check`, and write README diffs,
  `results.json` and `summary.md` under `notes/review/<round>/` (default
  `round-2b`). The corpus itself is never written to.

## Layout

- `src/color/` — the color engine. `oklab.ts` (sRGB/linear/OKLab math),
  `transform.ts` (the v1 dark-mode color function: SVG, and the raster
  `uniform` engine), `base.ts` (the v2 base color mapping of the selective
  raster engine), `canvas.ts` (the tone of ink on a transparent canvas, which
  reads on the dark page and on a white one), `readable.ts` (ink on a
  transparent canvas that reads on the dark page as it is: colors stay, grays
  do not fall below about 4.5:1), `css.ts` (CSS color parsing and formatting).
- `src/raster/` — `probe.ts` (format, size, animation), `pixels.ts` (decode to
  8-bit sRGB RGBA), `regions.ts` (region analysis: kept vivid fills, pictures
  and figures, shadows, the plan of what to keep and override), `figures.ts`
  (which connected pieces on a transparent canvas are figures that read on the
  dark page as they are: mascots, emblems, marks, but not light panels),
  `morph.ts`
  (distance transforms and component labeling), `transform.ts` (the selective
  and the uniform per-pixel transform, and re-encoding), `guard.ts` (the
  contrast guard: the share of strong text and line edges a variant loses, on
  the dark page and on a white one), `canvas.ts` (which ink stands on the
  transparent canvas, per connected piece; `convertPixels` applies it before
  the order guard),
  `order.ts` (the order guard: the color scales of an image and whether a
  variant shows their tones in order; `convertPixels` in `transform.ts` falls
  back to the uniform function when the selective transform would fold one),
  `page.ts` (how an image with a transparent canvas reads on the dark page as
  it is: the share of its readable edges that the dark page takes away, and
  its dark panels, the opaque dark bodies that carry readable content).
- `src/svg/` — `tokenize.ts` (offset-preserving XML tokenizer), `css.ts`
  (declaration scanner), `transform.ts` (color rewriting by color slot,
  unsafe-construct detection, the v1 `transformSvg`), `render.ts`
  (rasterizing an SVG for measurement), `selective.ts` (`convertSvg`: the
  selective transform, which renders the image, runs the raster region
  analysis, finds each color slot with a marker rendering and keeps or maps
  it; falls back to the v1 function when the mapping is unreliable; its
  second half `finishSvg` evens the ink on the canvas and runs the order
  guard), `canvas.ts` (ink on a transparent canvas per color slot; a slot that
  also paints on a panel is split by pinning elements), `markers.ts` (marker
  colors and renderings that locate the slots).
- `src/classify/` — `metrics.ts` (pixel measurements, with the region
  analysis for rasters and selectively converted SVGs), `decide.ts` (decision
  rules and thresholds), `index.ts` (file-level entry point; builds the
  variant of every image that would convert and runs the contrast guard).
- `src/discover/` — `markdown.ts` (image references with source offsets,
  darkreadme's own `<picture>` shape), `html.ts` (small HTML tag tokenizer),
  `resolve.ts` (src to file, repository root, author-made dark variants).
- `src/write/` — `--write`/`--check`: `manifest.ts` (the generation record
  `.darkreadme.json`, content hashes, `ENGINE_VERSIONS`: bump it when an
  engine's output bytes or its decisions change; a record of the current
  engine version is trusted, so its image is not classified again), `plan.ts` (what to generate and which bytes
  to replace; shared by dry run, check and write), `rewrite.ts` (URLs,
  `<picture>` text, offset edits and the re-parse check), `apply.ts`
  (carrying out a plan), `fs.ts` (atomic writes inside the repository),
  `index.ts` (`execute`: the whole pipeline for every mode).
- `src/run.ts` — discovery and classification of every reference (the report). `src/report.ts`, `src/preview.ts` —
  text/JSON report and the HTML preview. `src/cli.ts` — the command line.
  `src/index.ts` — the programmatic API. `src/glob.ts`, `src/convert.ts`,
  `src/types.ts` — small shared pieces.
- `test/` — vitest suites, one per area (`fixtures-kept.test.ts` checks kept
  regions pixel by pixel on fixture files; its rectangles follow the geometry
  in `scripts/make-fixtures.mjs`; `write.test.ts` runs `--write`/`--check` on
  throwaway repositories; `guard.test.ts` and `svg-selective.test.ts` cover
  the contrast guard and the selective SVG transform; `order.test.ts` covers
  the order guard and measures the lightness of every heatmap cell;
  `page.test.ts` covers the reading on the dark page and the panels on a
  transparent canvas; `canvas-tone.test.ts`, `canvas.test.ts` and
  `svg-canvas.test.ts` cover the tone of ink on a transparent canvas as a
  color function, in rasters and in SVGs, `readable-ink.test.ts` ink that
  already reads and `figures.test.ts` the kept figures (each rule can be
  switched off with the development options `readableInk` and `figures`), `bright-ink.test.ts` the option and
  its record; `repo.ts` makes the throwaway repositories). `fixtures/` — synthetic evaluation images,
  `expected.json`, the verdict every fixture must get, and `scales.json`, the
  sample points of the cells of the heatmap fixtures (written by the generator).
- `scripts/` — `make-fixtures.mjs`, `make-demo.mjs`, `fetch-corpus.mjs`,
  `review-sheets.mjs`, `write-corpus.mjs`, `snapshot-verdicts.mjs` and
  `compare-verdicts.mjs` (development tools; they import from `dist/`).
- `README.md` (public README; `docs/images/` holds its images and their dark
  variants, `.darkreadme.json` their generation record), `action.yml` (the
  composite GitHub Action), `.github/` (CI matrix, issue forms),
  `CONTRIBUTING.md`, `CHANGELOG.md`.
- The npm package ships `dist/` only (`files` in `package.json`); `prepack`
  rebuilds it.
- `corpus/`, `notes/` and `.tmp/` are git-ignored and local-only.
