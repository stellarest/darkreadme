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

_To be filled in once the scaffolding exists (install, build, test, lint, run)._

## Layout

_To be filled in once the scaffolding exists._
