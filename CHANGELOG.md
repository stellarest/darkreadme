# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## 0.1.3 — 2026-12-23

- Fixed: mascots, emblems and marks on a transparent canvas were recolored
  like text, although they read on a dark page as they are: faces turned gray
  and pupils white. Such a figure, one connected piece in several clearly
  different tones, is now kept whole, also when it shares a color with the
  text next to it. Some logos that were skipped because of their mascot are
  now converted, and only their text changes. An image that is nothing but a
  figure is skipped as `theme-neutral`.
- Fixed: text and lines on a transparent canvas in a middle tone that already
  read on a dark page came out darker than they were. Colored ink with 4.5:1
  on the dark page that is clearly visible on white now keeps its color, and
  gray ink stays at about 4.5:1, in the order of the grays.
- A box with a light ground (a flame graph, a framed white panel with icons)
  is not a figure. It still becomes a dark panel, as in 0.1.2.
- Both fixes hold with `--bright-ink`, too. With that option a variant is
  therefore no longer always the one of 0.1.1.
- Variants of images without transparent parts are the same as in 0.1.2, byte
  for byte. The engine versions in `.darkreadme.json` are now
  `raster-selective-8` and `svg-selective-6`. Variants made by earlier
  versions are not stale and are not regenerated: run `--write --refresh` to
  bring them up to date.
- After an upgrade, `--check` fails if this version converts an image that
  the earlier one skipped; run `--write` once. An image that was converted
  and is now skipped does not fail the check. It keeps its `<picture>` and
  its dark variant, also with `--refresh`, and the report lists it under "No
  longer converted". To show the original image again, remove the `<picture>`
  and the `.dark` file by hand.
- `--json` has the share of the image that is kept as figures as
  `metrics.regions.keptFigureShare`.

## 0.1.2 — 2026-12-22

- Fixed: the dark variant of an image with a transparent canvas could not be
  read on a light page. Browsers pick the variant by the theme of the
  operating system, so a reader with a dark system and a light GitHub theme
  sees it on white, where text turned nearly white was gone. Ink that stands
  directly on a transparent canvas now takes a middle tone that reads on both
  pages: black becomes a gray with about 3:1 on white and 6:1 on the dark
  page, and dark colors keep their hue. Text on a panel that is part of the
  image keeps the bright tone.
- A variant with transparent parts is also compared with the original on a
  white page. If text or lines would not be visible there, the image is
  skipped as `uncertain` ("would not read on a light page"). The measurement
  is in `--json` as `metrics.lightPage`.
- The contrast check no longer counts an outline that took on the tone of the
  box it surrounds, as long as it shows against the page, and now counts a
  line that vanishes where it crosses a vivid box.
- `--bright-ink` turns the new tone and the check on a white page off: the
  variants are those of 0.1.1, byte for byte. `.darkreadme.json` records the
  option only for variants made with it.
- Variants of images without transparent parts are the same as in 0.1.1, byte
  for byte. The engine versions in `.darkreadme.json` are now
  `raster-selective-7` and `svg-selective-5`. Variants made by earlier
  versions are not stale and are not regenerated: run `--write --refresh` to
  give them the new tone.

## 0.1.1 — 2026-12-20

- Markdown files that a Doxygen configuration reads (through `INPUT` or
  `USE_MDFILE_AS_MAINPAGE`) are no longer rewritten, because Doxygen prints
  `<picture>` as text. Their dark variants are still generated, and the
  report names the file, the configuration that reads it and why. `--check`
  does not fail on these references. A darkreadme `<picture>` already in such
  a file gets a warning and is left as it is.
- `--allow-doxygen` rewrites those files anyway.
- `--json` adds `changes.held`, `changes.doxygen` and a `held` field on the
  references that were left alone. Existing fields are unchanged.
- Fixed: a dark window or card with a transparent margin around it (a
  terminal screenshot with a window shadow, a dark card with padding) was
  converted as `dark-on-transparent` and came out as a light box on the dark
  page. Such an image is now judged by its panel and skipped as
  `already-dark`.
- Images with a transparent canvas are now read as they would appear on the
  dark page. `dark-on-transparent` requires that a real share of the readable
  content (text, lines, marks) loses its contrast there. Dark content that
  keeps its contrast, such as black on a mid-gray plate, is `theme-neutral`.
  A dark panel next to dark content that does vanish is `uncertain`. The
  measurements are in `--json` as `metrics.darkPage`.
- Every image that is still converted gets the same variant as in 0.1.0, byte
  for byte. The engine versions in `.darkreadme.json` are now
  `raster-selective-6` and `svg-selective-4`, so images recorded by 0.1.0 are
  classified again; their variants are not regenerated without `--refresh`.
- An image that 0.1.0 converted and this version skips keeps its `<picture>`,
  its dark variant and its record, and `--check` passes. The report lists it
  under "No longer converted". To show the original image again, remove the
  `<picture>` and the `.dark` file by hand.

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
