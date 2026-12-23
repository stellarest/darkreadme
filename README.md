<picture>
<source media="(prefers-color-scheme: dark)" srcset="docs/images/logo.dark.png"><img src="docs/images/logo.png" alt="darkreadme" width="380"></picture>

[![npm version](https://img.shields.io/npm/v/darkreadme)](https://www.npmjs.com/package/darkreadme)
[![CI](https://github.com/stellarest/darkreadme/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/stellarest/darkreadme/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/npm/l/darkreadme)](LICENSE)

**Dark-mode versions of your README images, in one command.**

![A light architecture diagram on the left and the dark variant darkreadme made from it on the right, both on a dark page](docs/images/hero.png) <!-- darkreadme-ignore -->

```sh
npx darkreadme --write
```

README images are almost always drawn for a light page. On GitHub's dark theme
a diagram becomes a glaring white box, and a logo with dark text on a
transparent background disappears into the page. GitHub can show a different
image per theme with `<picture>`, but somebody has to make that second image
and write the HTML.

darkreadme does both. It finds the images your Markdown references, makes a
dark variant next to each one that needs it (`arch.png` → `arch.dark.png`),
and wraps the reference in a `<picture>` so that browsers show the dark
variant to readers whose system is in dark mode. Everything else in your files
stays as it was.

## What it does differently

### It is not an invert filter

![The same diagram after CSS invert(1) hue-rotate(180deg) on the left, with a negative photo and changed brand colors, and after darkreadme on the right, with the photo and colors intact](docs/images/vs-invert.png) <!-- darkreadme-ignore -->

The usual one-line dark mode, `filter: invert(1) hue-rotate(180deg)`, turns
photos into negatives and shifts every brand color. darkreadme changes only
the paper and the ink: white turns into the dark page color, black into the
light text color, and pastel fills into dark tinted fills. Photos, the brand
colors of a logo and vivid color chips, together with what they enclose, are
kept pixel for pixel. Most soft drop shadows are removed instead of turning
into glows.
After converting, darkreadme checks that edges which were clearly readable in
the original still are; if some are lost, it skips the image.

### When unsure, it skips

![Three images darkreadme leaves alone: a photo (skip, photo), a dark editor screenshot (skip, already-dark) and a vivid logo on a transparent background (skip, theme-neutral)](docs/images/skips.png) <!-- darkreadme-ignore -->

A skipped image costs you nothing; a ruined one costs you a README. Photos,
screenshots that are already dark, images that read fine on both themes and
images that are already themed are left alone, and the report tells you why
for each one (see [reason codes](#reason-codes)). If you disagree, you can
force or prevent any single conversion.

### It uses the `<picture>` element GitHub already supports

![Animation: the light diagram fades into its dark variant on a dark page](docs/images/hero-animated.gif) <!-- darkreadme-ignore -->

No JavaScript, no external service, no special URL fragments: a standard
`<picture>` with a `prefers-color-scheme` source. Only the bytes of each image
reference change, so the diff is small and easy to review. Running darkreadme
again changes nothing, and a variant is regenerated only when its source image
changes. It works offline and gives the same output for the same input; it
uses no network, telemetry, machine-learning model or API key.

This README uses darkreadme for its own images. Switch your system between
light and dark mode and the logo at the top and the two pictures below change
with it:

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/architecture.dark.png"><img src="docs/images/architecture.png" alt="Architecture of a made-up photo service: a logo, boxes with pastel fills, color chips and a photo thumbnail"></picture>

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/chart.dark.png"><img src="docs/images/chart.png" alt="A line chart of request latency with three colored series"></picture>

## Usage

You need Node.js 20 or newer. Run it in the root of your repository:

```sh
npx darkreadme            # dry run: report what --write would do, change nothing
npx darkreadme --write    # generate the dark variants and rewrite the Markdown
npx darkreadme --check    # for CI: exit 1 if something is out of date
```

Or install it as a development dependency with `npm install --save-dev darkreadme`.

The dry run lists every image with a decision, a [reason](#reason-codes) and
a confidence, and then exactly what `--write` would do:

```text
darkreadme 0.1.2 (dry run: nothing is written)
Markdown: README.md

convert dark-on-transparent  1.00  docs/logo.png
convert light-background     1.00  docs/arch.png
skip    photo                1.00  docs/team.jpg
skip    already-dark         1.00  docs/editor.png

4 images: 2 to convert, 2 skipped (1 already-dark, 1 photo)

Dark variants:
  generate  docs/logo.dark.png  (new)
  generate  docs/arch.dark.png  (new)

Markdown:
  README.md: 2 references to <picture> (lines 1, 5)

--write would generate 2 dark variants and rewrite 1 Markdown file.
```

| Option             | What it does                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[paths...]`       | Markdown files, directories or globs to read. Default: `README.md`. Directories are searched recursively.                                               |
| `--write`          | Generate the dark variants and rewrite the Markdown.                                                                                                    |
| `--check`          | Change nothing; exit 1 if a variant is missing or stale or a reference is not rewritten yet.                                                            |
| `--no-rewrite`     | Generate the variants (and the record) only; leave the Markdown alone.                                                                                  |
| `--allow-doxygen`  | Also rewrite Markdown files that a Doxygen configuration reads. Without it they are left alone, because Doxygen prints `<picture>` as text.             |
| `--refresh`        | Regenerate every recorded variant that is in use, for example after upgrading darkreadme.                                                               |
| `--include <glob>` | Convert matching images even when the classifier would skip them. Repeatable.                                                                           |
| `--exclude <glob>` | Never convert matching images. Repeatable.                                                                                                              |
| `--bg <color>`     | Dark background color. Default `#0d1117`, GitHub's dark page.                                                                                           |
| `--fg <color>`     | Dark foreground (text) color. Default `#f0f6fc`.                                                                                                        |
| `--bright-ink`     | On a transparent canvas, give dark ink the full foreground color even though it does not read on a light page. See [How it works](#how-it-works).       |
| `--preview [file]` | Write an HTML page showing every image on a light and a dark page, original next to variant, with the reasons. Default file: `darkreadme-preview.html`. |
| `--json`           | Print a machine-readable report.                                                                                                                        |
| `-h`, `--help`     | Show the help.                                                                                                                                          |
| `-v`, `--version`  | Print the version.                                                                                                                                      |

A glob without a slash matches the file name at any depth, as in
`.gitignore`: `--exclude "*.svg"`, `--include docs/diagrams/**`.
`--include` overrides the classifier for everything it matches, photos
included, so keep the glob narrow.

To leave a single image alone, put this comment before the image or at the
end of its line:

```text
<!-- darkreadme-ignore -->
![Screenshot](docs/screenshot.png)

![Screenshot](docs/screenshot.png) <!-- darkreadme-ignore -->
```

A comment on its own line applies to the image on the next line that is not
blank, so it keeps working when a formatter such as Prettier puts a blank
line after it. A comment at the end of a line with an image applies to that
line only.

If a Doxygen configuration (`Doxyfile`) reads a Markdown file, darkreadme
generates the dark variants of its images but leaves the file itself as it
is, and the report says which configuration reads it. `--allow-doxygen`
rewrites it anyway; see [Limitations](#limitations).

| Exit code | Meaning                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------- |
| 0         | Success. With `--check`: everything is up to date.                                                            |
| 1         | `--check` found something out of date, no Markdown file was found, or a file could not be written.            |
| 2         | Invalid arguments (unknown option, bad color, `--write` with `--check`), or an unreadable `.darkreadme.json`. |

### What it writes

- A dark variant next to each converted image, in the same format and size:
  `docs/arch.png` → `docs/arch.dark.png`. Author-made variants are respected:
  if `arch-dark.png`, `arch_dark.png` or `arch.dark.png` already exists and
  darkreadme did not make it, that file is used and nothing is generated.
- `.darkreadme.json` in the repository root: what darkreadme generated, from
  which source (by content hash), with which settings and on which decision.
  This is how it knows which variants are its own, which are stale and which
  were edited by hand (those are never overwritten). An image whose source and
  variant still match the record is not analyzed again, which keeps later runs
  and `--check` fast. Commit the file along with the variants.
- The Markdown, changed only where an image reference becomes a `<picture>`:

```diff
-<img src="docs/logo.png" alt="Acme" width="300">
+<picture>
+<source media="(prefers-color-scheme: dark)" srcset="docs/logo.dark.png"><img src="docs/logo.png" alt="Acme" width="300"></picture>

-![Architecture](docs/arch.png "How requests flow")
+<picture><source media="(prefers-color-scheme: dark)" srcset="docs/arch.dark.png"><img src="docs/arch.png" alt="Architecture" title="How requests flow"></picture>

-| [![Chart](docs/chart.png)](docs/chart.png) |
+| [<picture><source media="(prefers-color-scheme: dark)" srcset="docs/chart.dark.png"><img src="docs/chart.png" alt="Chart"></picture>](docs/chart.png) |
```

A Markdown image becomes a one-line `<picture>`, so it stays where it was: in
a paragraph, a table cell, a list item or a link. An existing `<img>` tag is
kept verbatim inside the `<picture>`, with its `width`, `align` and other
attributes. An `<img>` that starts an HTML block gets the two-line form above
so that the block still renders the same. darkreadme recognizes its own
`<picture>` on later runs and updates it in place; a `<picture>` you wrote
yourself is never touched.

darkreadme never deletes a file and never turns a `<picture>` back into a
plain reference. If an image that was converted is skipped later (a newer
version judges it differently, or the image itself changed), its `<picture>`
and its dark variant stay as they are, `--check` still passes, and the report
lists the image under "No longer converted". To show the original image
again, remove the `<picture>` and the `.dark` file by hand.

## Reason codes

| Decision | Reason                | Meaning                                                                                                                                                                                                                                                                                  |
| -------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| convert  | `light-background`    | Opaque graphic on a light background: diagram, chart, flat UI screenshot.                                                                                                                                                                                                                |
| convert  | `dark-on-transparent` | Transparent background with dark content standing on the canvas itself (text, lines, a mark), which would lose its contrast on a dark page.                                                                                                                                              |
| convert  | `forced`              | Matched `--include`.                                                                                                                                                                                                                                                                     |
| skip     | `photo`               | Photographic or natural content.                                                                                                                                                                                                                                                         |
| skip     | `already-dark`        | The background is already dark. That includes a dark window or card with a transparent margin around it.                                                                                                                                                                                 |
| skip     | `theme-neutral`       | Transparent image that reads fine on both light and dark pages.                                                                                                                                                                                                                          |
| skip     | `mixed-content`       | Picture-like parts that do not separate cleanly from the drawing around them.                                                                                                                                                                                                            |
| skip     | `uncertain`           | The signals disagree, the confidence is too low, the converted image would lose contrast, would not read on a light page or would scramble a color scale, an SVG paints a kept mark and other content with one color, or a dark panel sits next to dark content on a transparent canvas. |
| skip     | `unsupported`         | Remote, animated, missing, unreadable, tiny (under 16 px) or huge, or an SVG it cannot safely rewrite.                                                                                                                                                                                   |
| skip     | `already-themed`      | Already inside a themed `<picture>`, marked `#gh-dark-mode-only`/`#gh-light-mode-only`, or an SVG that adapts to the theme itself.                                                                                                                                                       |
| skip     | `adopted`             | An author-made dark variant exists and is used instead.                                                                                                                                                                                                                                  |
| skip     | `excluded`            | Matched `--exclude` or a `darkreadme-ignore` comment.                                                                                                                                                                                                                                    |

## GitHub Action

The repository is also a composite action that installs the published package
from npm, outside your checkout, and runs it.

| Input          | Default     | Meaning                                                     |
| -------------- | ----------- | ----------------------------------------------------------- |
| `mode`         | `check`     | `check` (fail when something is out of date) or `write`.    |
| `paths`        | `README.md` | Markdown files, directories or globs, separated by spaces.  |
| `args`         |             | More command-line options, e.g. `--exclude docs/photos/**`. |
| `version`      | `0.1.2`     | The darkreadme version from npm to run.                     |
| `node-version` | `22`        | The Node.js version to set up (20 or newer).                |

`paths` and `args` are split on spaces, so a value cannot contain a space.
Globs are passed to darkreadme as they are, without quotes.

Fail a pull request whose README images are out of date:

```yaml
# .github/workflows/darkreadme.yml
name: darkreadme
on:
  pull_request:
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: stellarest/darkreadme@v0.1.2
        with:
          mode: check
```

Or keep them up to date for you: regenerate on every push to `main` and open a
pull request when something changed. This example uses
[peter-evans/create-pull-request](https://github.com/peter-evans/create-pull-request);
the repository setting "Allow GitHub Actions to create and approve pull
requests" must be on.

```yaml
# .github/workflows/darkreadme-update.yml
name: darkreadme update
on:
  push:
    branches: [main]
permissions:
  contents: write
  pull-requests: write
jobs:
  update:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: stellarest/darkreadme@v0.1.2
        with:
          mode: write
      - uses: peter-evans/create-pull-request@v8
        with:
          branch: darkreadme/update
          commit-message: 'docs: update dark-mode README images'
          title: 'docs: update dark-mode README images'
          body: Dark variants generated by darkreadme.
```

## How it works

1. **Discover.** Markdown is parsed with a CommonMark + GFM parser that keeps
   source offsets: inline and reference-style images, images inside links and
   raw `<img>` tags. Code blocks and inline code are ignored. Paths are
   resolved relative to the Markdown file (`/` means the repository root).
2. **Classify.** Each image is measured: the background from its border
   pixels, transparency, lightness, how concentrated its palette is, and where
   it has texture (photos) versus flat fills with sharp edges (drawings). A
   region analysis finds what must not change: vivid fills with what they
   enclose, photos and other picture-like regions, and mascots and emblems on
   a transparent canvas. Transparency alone does not mean that the content stands on the page: an image with a transparent
   canvas is also read as it would appear on the dark page. A black wordmark
   loses its contrast there and is converted. A dark terminal window with a
   shadow margin loses nothing, because its light text stands on its own dark
   background, and is left alone. Each rule errs toward skipping.
3. **Transform.** Every pixel outside the kept regions is split into a white,
   a black and a pure-hue part. White becomes the dark background. Ink
   (black, grays, dark colors with little hue) becomes the light foreground.
   A vivid color keeps its color, and is lightened only when it would be too
   dark to read on the dark page, and only until it reads (a contrast of
   4.5:1). Kept regions are copied unchanged. Alpha is never touched. SVGs
   are rewritten in the markup, color by color; darkreadme renders the SVG to
   find out which colors paint kept regions and leaves those as they are.

   On a transparent canvas the page itself is the background, and the dark
   variant can end up on a light page (see [Limitations](#limitations)). Ink
   that stands directly on such a canvas therefore becomes a middle tone
   instead of nearly white: black turns into a gray with a contrast of about
   3:1 on white and 6:1 on the dark page, and a dark blue stays blue. Text on
   a panel that is part of the image keeps the bright tone. If your readers
   only ever see the variant on a dark page, `--bright-ink` gives this ink the
   full foreground color.

   What already reads on the dark page must not come out worse. On a
   transparent canvas, a drawing in several tones that reads there as it is (a
   mascot, an emblem, a mark with a gradient) is kept whole, dark outlines and
   pupils included; if it is all there is, the image is skipped as
   `theme-neutral`. A box with a light ground (a flame graph, a framed white
   panel with icons) is no such drawing and becomes a dark panel. Text and
   lines in a color that has 4.5:1 on the dark page and is clearly visible on
   white keep that color, and middle grays stay at about 4.5:1. Both hold with
   `--bright-ink`, too.

4. **Guard.** The variant is compared with the original: if edges that were
   strong in the original have collapsed, or the steps of a color scale are
   no longer in order, the image is skipped. A variant with transparent parts
   has to pass the same comparison on a white page.
5. **Rewrite.** Only the bytes of each image reference are replaced. Before a
   file is written, the result is parsed again: if any image reference got
   lost or a new `<picture>` does not read back as intended, the file is left
   as it was.

The full specification is in [docs/SPEC.md](docs/SPEC.md).

## Limitations

- **The dark variant can show up on a light page.** `<picture>` follows the
  theme of the operating system, not the theme chosen on GitHub. With a dark
  system and a light GitHub theme, Safari and Chrome show the dark variant on
  the light page (checked in December 2026). An opaque variant brings its own
  dark background and reads there. On a transparent canvas the ink takes a
  middle tone that reads on both, which is less contrast on a dark page than
  the full foreground color would have. Vivid colors that are kept as they
  are can be as weak on white as they were in the original.
- **A mascot or mark that is mostly dark is recolored.** On a transparent
  canvas a drawing is kept whole only if it reads on the dark page as it is.
  One with a body that is too dark there, or with dark limbs that would be
  gone, is converted tone by tone like a diagram: it can be seen again, but a
  face or a pair of eyes may look inverted. A mark made of separate pieces is
  judged piece by piece. If you don't like the result, exclude the image.
- **Remote images** (`https://…`, including badges) are skipped. Only files in
  the repository are converted.
- **Animated** GIF, APNG and WebP are skipped.
- **SVGs** with embedded raster images, color-changing filters, external
  stylesheets or `foreignObject` are skipped. SVGs whose colors cannot be
  traced to the areas they paint (many gradients, elements reused with
  `<use>`) get a simpler per-color conversion that keeps text on colored fills
  readable but moves vivid colors toward a middle lightness. Deciding which
  colors to keep renders the SVG, so for an SVG with text the fonts installed
  on the machine can play a part.
- **An SVG in which one color definition paints both a mark and text** (one
  CSS rule, one inherited `fill`) is converted only when the two can be told
  apart element by element; the mark's elements then get their original color
  written inline. Otherwise it is skipped (`uncertain`).
- **Figures with photos in them** are converted only when every photo
  separates cleanly from the drawing around it. Otherwise, and when a figure
  contains pale, washed-out photo patches that might go unnoticed, the whole
  image is skipped.
- **Color scales** (heatmaps, sequential legends) keep their order, but their
  lightness runs the other way: "darker means more" becomes "lighter means
  more". When keeping some colors as they are would put the steps of a scale
  out of order, the whole image is converted without keeping any color: the
  lightness of every color is inverted, so the steps of the scale look
  different from the original but stay in order. If even that would not keep
  the order, the image is skipped (`uncertain`). A scale of fewer than four
  steps is not recognized as one. The dark steps of a scale can also end up
  closer together than they were, because each one is lightened only until it
  reads. On a transparent canvas they come closer still.
- **A dark panel next to dark text on a transparent canvas** is skipped
  (`uncertain`). Converting it would make the text readable and turn the
  panel, which already reads on a dark page, into a light box. A small dark
  badge next to a dark wordmark does not count: the image is converted and
  the badge becomes light with dark text.
- **Drop shadows** that fade softly into the paper are removed. The darkest
  line of a shadow right under an outline can remain as a slightly thicker
  outline, and a shadow drawn with hard steps is treated like any other gray.
- **A color that is too dark to read can end up slightly different in two
  places.** A line or a word in such a color is lightened until it reads,
  while a solid swatch of the same color is kept exactly as it is. In the
  chart above the lines are a little lighter than their legend swatches.
  Colors that already read are not changed.
- **White inside a colored shape is ambiguous.** On white paper, the white
  middle of a ring may be a white disc or a hole. darkreadme reads it as a
  hole, where the dark page shows through, unless the shape also carries
  small white details of its own, as the Lumen logo above does; then it stays
  white. The small counters of bold colored letters can stay white as well.
- **Markdown that Doxygen also reads is not rewritten.** Doxygen prints
  `<picture>` and `<source>` as text, so a README that is also a Doxygen main
  page would come out damaged there. darkreadme looks for `Doxyfile`,
  `Doxyfile.*` and `*.doxyfile` in the repository and leaves alone every
  Markdown file one of them reads through `INPUT` or `USE_MDFILE_AS_MAINPAGE`.
  It still generates the dark variants and reports the file. When it cannot
  tell (a variable, an `@INCLUDE` it cannot find), it assumes Doxygen reads
  the file. Run with `--allow-doxygen` to rewrite such files anyway. A
  repository that uses one README for both can let darkreadme rewrite a copy
  that only GitHub shows, or have its docs build replace each `<picture>`
  with the `<img>` inside it before Doxygen runs. When a configuration does
  not name the file (it reads a generated copy, for example), the rewrite
  goes ahead with a note.
- **Only where `<picture>` is honored.** Places that ignore `<source>` show the
  original image, which is the safe fallback.
- **Markdown only.** MDX and documentation-site syntax are not supported.

If darkreadme makes an image worse, that is the most important kind of bug.
Please [report it](https://github.com/stellarest/darkreadme/issues/new?template=bad-conversion.yml)
with the original image.

## FAQ

**Why does it add files to my repository?**
GitHub cannot restyle an image. A `<picture>` needs a second image at a real
URL, and the simplest place for it is next to the original in your
repository. A variant has the same format and dimensions as its source.
`.darkreadme.json` lets later runs tell darkreadme's files from yours and
regenerate only what changed.

**I don't like one of the conversions. How do I take it back?**
Put the original image reference back in place of the `<picture>`, add a
`<!-- darkreadme-ignore -->` comment to it (or use `--exclude`), and delete
the `.dark` file. darkreadme does not remove a `<picture>` it wrote and never
deletes an image. Once the `.dark` file is gone and no Markdown file refers
to it, the next `--write` drops its entry from `.darkreadme.json`.

**How does the README look on npm?**
npm has no dark theme. The `<img>` inside each `<picture>` is your original
image, so a site that drops the `<source>` shows the original. npm keeps the
`<picture>` but wraps the `<img>` in a link, so browsers ignore the
`<source>` there and show the original (checked with darkreadme 0.1.0).

**Will a second run change anything?**
No. Running `--write` again on an unchanged repository produces no diff. When
a source image changes, only its variant is regenerated.

**I upgraded. Why do the variants still look the same?**
A new version does not regenerate variants by itself, so an upgrade causes no
diff. Up to version 0.1.1, dark ink on a transparent background became nearly
white. Run `npx darkreadme --write --refresh` once to give those variants the
tone that also reads on a light page.

**Can I use other colors?**
Yes: `--bg` and `--fg`. They are recorded, and variants made with other
colors count as stale; so does a variant made with or without `--bright-ink`
when you run the other way. On a transparent canvas, readability on white
comes first: with a `--bg` lighter than the default, ink there can end up
below 4.5:1 on the dark page.

## In the wild

The dark versions of the benchmark charts in the
[simdutf](https://github.com/simdutf/simdutf) README were made with darkreadme
([simdutf/simdutf#1157](https://github.com/simdutf/simdutf/pull/1157)).

## Contributing

Bug reports with the original image are the most useful contribution: a bad
conversion, or an image that should have been converted and was not. See
[CONTRIBUTING.md](CONTRIBUTING.md) for the development setup.

## Credits

darkreadme is made and maintained by
[YOMIFISH STUDIO](https://yomifish-studio.com). It was built together with
Claude, the AI model made by Anthropic.

## License

[MIT](LICENSE)
