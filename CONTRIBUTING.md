# Contributing to darkreadme

Thank you for helping. The most useful contribution is a report of a
conversion that went wrong, with the original image.

## Reporting a bad conversion

darkreadme's first rule is to never make an image worse. If it did, please
[open a "Bad conversion" issue](../../issues/new?template=bad-conversion.yml)
and attach:

- **the original image file**, not a screenshot of it, so that the conversion
  can be reproduced exactly (only images you are allowed to share);
- what got worse, ideally with a screenshot of the dark variant on a dark
  page;
- the `npx darkreadme --json` entry for that image, which holds the decision
  and the measurements behind it.

An image that should have been converted but was skipped is worth reporting
too ("Missed image"), with the same attachments. Those are lower priority:
skipping when unsure is intended.

## Development

You need Node.js 20 or newer. Everything runs from the repository root.

```sh
npm install          # dependencies, local only
npm run build        # compile src/ to dist/
npm test             # the vitest suite (no build needed)
npm run lint         # ESLint and a Prettier check; npm run format fixes formatting
npm run typecheck    # type-check src/ and test/
node dist/cli.js     # run the CLI after a build (dry run)
```

Inside this repository `npx darkreadme` runs the local project, not the
package from npm, so use `node dist/cli.js`.

The specification is [docs/SPEC.md](docs/SPEC.md). Read it before changing
behavior. Its principles come first: never make an image worse, skip when
unsure, idempotent, minimal diffs, deterministic and offline. The tool uses no
network access, telemetry, machine-learning models or API keys.

Ground rules for changes:

- Every behavior has a test. Do not weaken, skip or delete a test to get a
  green run.
- Prefer a few dozen lines of code to a new dependency. A new runtime
  dependency needs a reason in its commit message.
- If a change alters the bytes an engine produces, bump its entry in
  `ENGINE_VERSIONS` (`src/write/manifest.ts`).
- Small commits in the Conventional Commits style (`fix(raster): …`,
  `feat(svg): …`, `docs: …`).

## Fixtures

`fixtures/` holds synthetic test images and `fixtures/expected.json`, the
decision every fixture must get. All of them are drawn by
`scripts/make-fixtures.mjs`; never add a third-party image to the repository.
To add a fixture:

1. Draw it in `scripts/make-fixtures.mjs` and run `npm run fixtures`.
2. Add its expected decision and reason to `fixtures/expected.json`.
3. If parts of it must stay unchanged in the dark variant, add those
   rectangles to `test/fixtures-kept.test.ts`.
4. Commit the generated files. Text rendering depends on the fonts of the
   machine, so other machines need not produce identical bytes.

## README images

The images in `docs/images/` are drawn by `scripts/make-demo.mjs`. After
changing one, run:

```sh
npm run demo
node dist/cli.js --write README.md
```

The second command regenerates the README's own dark variants; CI fails when
they are out of date.

## Evaluation corpus (optional, local only)

`npm run corpus` downloads the images of a list of public READMEs into
`corpus/` for evaluation, and `npm run review` and `npm run write-corpus`
build contact sheets and test runs from it. These images belong to their
authors: `corpus/` is git-ignored and must never be committed.

## Releasing (maintainers)

1. Update the version in `package.json` and `package-lock.json`
   (`npm version --no-git-tag-version X.Y.Z`), the `version` default in
   `action.yml` and the version in the README (the sample output, the input
   table and the workflow examples), and date the `CHANGELOG.md` entry. Run
   `npm run build` and `node dist/cli.js --write --refresh README.md`, so that
   `.darkreadme.json` names the new version. Commit, but do not push yet.
2. Check the commit: `npm test`, `npm run lint`, `npm run typecheck`,
   `node dist/cli.js --check` and `npm pack --dry-run`.
3. Publish to npm from that commit: `npm publish`.
4. Push to `main` and wait until every workflow passes.
5. Tag the same commit `vX.Y.Z`, push the tag and create the GitHub release,
   so that the action can be used as `stellarest/darkreadme@vX.Y.Z`.

Publishing comes before the push because this repository runs its own action
(`uses: ./`), which installs the version named in `action.yml` from npm and
fails while that version is not there.
