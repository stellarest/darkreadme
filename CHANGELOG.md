# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## 0.1.0 — 2026-12-15

First release.

- `darkreadme` CLI: dry run (default), `--write`, `--check`, `--refresh`,
  `--no-rewrite`, `--include`, `--exclude`, `--bg`, `--fg`, `--preview`,
  `--json`, and the `<!-- darkreadme-ignore -->` comment.
- Discovery of inline, reference-style and linked Markdown images and raw
  `<img>` tags, with already-themed images and author-made dark variants
  respected.
- Classifier with reason codes; skips photos, dark images, theme-neutral
  images, mixed content and anything uncertain.
- Raster engine (PNG, JPEG, WebP) that maps paper and ink and keeps vivid
  fills, pictures and what they enclose pixel for pixel, removes soft drop
  shadows, and checks the result for lost contrast. A vivid color that is too
  dark to read is lightened only until it reads.
- Order guard for color scales (heatmaps, sequential legends): a variant must
  show the steps of a scale in the same or the exactly reversed order. An
  image whose scale the usual conversion would scramble is converted with
  the lightness of every color inverted and nothing kept, or skipped.
- SVG engine that rewrites colors in the markup and decides which colors to
  keep by rendering, with a simpler per-color fallback. A color shared by a
  kept mark and by text is split element by element, or the SVG is skipped.
- Markdown rewriting to `<picture>` that changes only the image references,
  and a generation record, `.darkreadme.json`. An image whose source and
  variant still match the record is not analyzed again; an entry whose
  variant is gone and unreferenced is dropped by `--write`.
- Composite GitHub Action (`action.yml`).
