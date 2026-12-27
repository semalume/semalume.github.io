# semalume.github.io

The Semalume website, served at **https://www.semalume.org**.

Built with Astro and Tailwind CSS. The site is the public front door for the
Semalume project: specifications, grammar and theme registries, the syntax
playground, and repository links for the Rust, Ruby, Python, and TypeScript
runtimes.

## Development

```sh
npm install
npm run dev
npm run build
```

## Data distribution assets

The `/data` page and the versioned registry/bundle downloads under
`public/data/` are generated deterministically from the grammars data
distribution tree (the `semalume-data` output of the grammars registry
workflow: `index.json`, `bundles/<version>/semalume.bundle.json` and
`bundles/<version>.tar.gz`):

```sh
# Rebuild public/data/ + src/data/data-distribution.json from the sibling
# ../grammars/dist/data (or ../build; override with --source DIR or
# SEMALUME_DATA_DIR)
npm run build:data

# Verify the generated assets (checksums, manifests, tarball, metadata)
npm run check:data

# Validate a source tree and fail if the generated assets are stale
npm run check:data:source -- --source ../grammars/dist/data
```

`npm run build` runs `check:data` first, and the deploy workflow runs the
same gate before publishing, so stale or invalid bundles fail the build.

### Published-bundle immutability

Once a `bundle_version` is published, its bytes are immutable. The lock file
`src/data/published-bundles.json` records the canonical manifest checksum plus
the manifest and tarball digests/byte counts for every published version.
`build-data-assets.mjs` (in build, `--check`, and `--verify` modes) and
`check-data-staleness.mjs` both refuse to proceed when a recorded version is
rebuilt with different bytes or disappears from the registry; only new bundle
versions are appended to the lock.

```sh
# Negative tests: tampered checksum/tarball/missing-lock entries are rejected.
npm run check:immutability
```

The lock records the current 1.0.0 bundle as the frozen baseline; future
releases append new versions instead of mutating 1.0.0 in place.

### Automated snapshot refresh and staleness

The `Refresh data snapshot` workflow (`.github/workflows/refresh-data.yml`)
downloads the latest `semalume-data` artifact from the grammars `registry`
workflow (or a specific `run_id` via `workflow_dispatch`, or a
`semalume-data-updated` `repository_dispatch` event; a daily schedule also
runs as a fallback), then runs:

```sh
node scripts/refresh-data-assets.mjs --source <extracted semalume-data dir>
node scripts/check-data-staleness.mjs --registry <dir>/index.json
```

`refresh-data-assets.mjs` validates the source tree, skips data work when the
snapshot already matches (same registry version, bundle checksums, vocabulary
and artifact counts), otherwise regenerates `public/data/` +
`src/data/data-distribution.json` (and appends new versions to
`src/data/published-bundles.json`) with `build-data-assets.mjs` and re-runs it
with `--verify` and `--check`. It then always regenerates
`public/playground/meta.json` + `public/playground/samples.json` (with
`--no-grammars`, pruning stale sample ids and restamping the registry version)
and runs `build-playground-meta --check` as a drift gate. When any of those
files changed the workflow commits them together on the
`automated/data-snapshot-refresh` branch and opens or updates a pull request.

`check-data-staleness.mjs` (also `npm run check:staleness`, wired into the
build-check and deploy workflows) enforces the pinned-bundle policy by default:
the recorded registry/bundle checksums must match the generated files and the
immutability lock. Pass `--registry FILE|DIR|URL` or `--registry-url URL` (or
set `SEMALUME_REGISTRY_URL`) to compare the snapshot with the latest registry
and fail when the snapshot lags it.

Cross-repo dispatch from `semalume/grammars` needs the `SITE_DISPATCH_TOKEN`
secret on the **grammars** repository (that secret is not stored here and is
optional: the grammars workflow skips the dispatch when it is absent). The
refresh workflow here needs `SEMALUME_CI_PAT_TOKEN` (the semalume-ci token) to
read grammars artifacts and push branches/PRs; when it is not configured the
workflow exits successfully with a notice instead of failing, and the daily
schedule picks up the refresh once the secret is added.

## Status receipts: benchmark & conformance

The `/status` page publishes summaries derived from the benchmark and
conformance receipts produced by `semalume/grammars` (`receipts/`) and selected
optimization receipts produced by `semalume/semalume-rs`
(`benchmarks/receipts/`): conformance pass counts (format, LSP, semantic-lint,
SMP), benchmark latency / throughput / payload summaries (competitive
fresh-process tokenize vs Pygments/Rouge/Tree-sitter/Shiki/Syntect, warm
in-process tokenize, four-runtime JSON tokenize, per-engine comparison,
incremental reparse, and the runtime payload budget), and runtime
optimizations (binding lookup index, parallel batch tokenize, precompile
plans).

The source receipts are checked in as snapshots under
`src/data/grammars-receipts/` and `src/data/runtime-receipts/`, so builds and
drift gates need no network or sibling checkout:

```sh
# Refresh the snapshots from sibling checkouts (grammars: ../grammars/receipts,
# semalume-rs: ../semalume-rs/benchmarks/receipts; override with --source DIR).
# Adds/updates only; stale files are reported, never deleted.
npm run receipts:sync
npm run receipts:sync:runtime

# Fail when a snapshot drifts from the sibling checkout (optional, local).
npm run check:receipts:upstream
npm run check:receipts:runtime:upstream

# Regenerate src/data/site-receipts.json (benchmarks + conformance + runtime summaries).
npm run build:receipts

# Drift gate: generated receipts must match the checked-in snapshots byte-for-byte.
npm run check:receipts

# Negative drift tests (snapshot edits, runtime receipt failures, failing
# conformance, txt mismatch, unknown files, sync behavior).
npm run check:receipts:test
```

Every snapshot file's sha256 is recorded in `src/data/site-receipts.json`.
`build-status-receipts.mjs` also verifies that each conformance suite passed,
that the `.txt` summary lines match the JSON receipts, that benchmark samples
match their iteration counts, that shared inputs agree across receipts, that
load-budget token parity holds, and that the runtime optimization receipt
metrics parse. `check:receipts` and `check:receipts:test` run in the
build-check and deploy workflows.

## Playground and language catalog

The playground (`/playground`) and the language catalog (`/grammars`) are
register-driven: nothing is hardcoded. At boot the playground fetches
`public/playground/register.json` (kind `semalume.register`), resolves its
`default_source` to the published registry index (`../data/index.json` → the
same snapshot as `public/data/index.json`), and builds the language picker and
theme rail from every `language` and `theme` artifact in the registry. Artifacts
are fetched on demand from their content-addressed URLs (rebased to the current
origin for local `/data/` paths) and verified against the registry's
`file_sha256` with WebCrypto before use.

The friendly names, descriptions, aliases, theme swatches, and sample sources
are derived from the registry snapshot + package/theme objects by:

```sh
# Regenerate public/playground/meta.json + public/playground/samples.json.
# Reads public/data/index.json and the object snapshot; when the sibling
# ../grammars checkout is present it also picks descriptions from
# ../grammars/languages/<id>/manifest.json and longest-valid corpus samples
# from ../grammars/languages/<id>/corpus/cases.json. Override with
# --grammars DIR (or --no-grammars to skip the corpus).
npm run build:playground-meta

# Smoke-test register resolution, URL rebasing, and sha256 verification.
npm run check:register
```

Both generated files are committed, so `npm run build` works without sibling
repositories; the build's `prebuild` step also reruns the metadata generator so
the catalog stays in sync with the snapshot. Rerun
`npm run build:playground-meta` after refreshing
`public/data/` with `npm run refresh:data` and whenever new languages are added
to the registry (for example `parg`, `smls`, `pubid`, `lml`) — they appear on
the site with no code changes. Without the sibling grammars corpus the script
rebuilds `samples.json` from the curated set + previous sample text, pruned to
the current registry languages and restamped with the registry version (it no
longer keeps a stale file); descriptions prefer the current package manifest
over previous generated metadata. Languages without a sample fall back to a
short placeholder comment at runtime.

Playground client logic lives in `src/scripts/playground/` (`main.ts`,
`language-combo.ts`, `theme-rail.ts`, `diagnostics.ts`, `share.ts`) and its CSS
in `src/styles/playground.css`; shared Node snapshot helpers and build-time
wasm preview rendering live in `src/lib/site-snapshot.mjs` and
`src/lib/wasm-preview.mjs`. The playground renders wasm diagnostics with
severity/position/recovery state and a retry action, verifies the local
vocabulary fallback against `index.vocabulary.sha256` before using it, tracks
edits per language (drafts survive language switches), and provides share
(compressed URL fragment), copy HTML/tokens, and JSON export controls with
dynamic issue prefills. `/themes` renders every registry theme with a real
wasm-projected preview, swatches, media coverage, provenance, and deep links to
`/playground/?theme=...`. `/grammars` paginates 60 cards per page and filters
client-side from an embedded catalog; `/status` publishes registry-driven
receipts and checks (see `scripts/build-status-receipts.mjs`).

### Legacy playground assets policy

`public/playground/languages/` and `public/playground/themes/` are legacy
pre-registry static assets (95 files). They are **retained** intentionally:
removing source assets requires explicit owner approval, so nothing under those
directories is deleted by automation. `scripts/build-playground-assets.mjs` is
the old unwired pipeline that produced them and is kept (deprecated) for
provenance; the registry pipeline (`register.json` + `public/data`) does not
reference those directories. The performance gate reports their size for
visibility only.

### Accessibility, performance, and browser gates

CI (`.github/workflows/check.yml` and `deploy.yml`) runs, in addition to the
data and conformance checks:

```sh
npm run check:a11y      # landmarks, labels, contrast, focus-visible, reduced motion, 16px inputs
npm run check:perf      # catalog pagination + HTML/JS/CSS size budgets
npm run check:browser   # headless Chrome wasm smoke + optional visual screenshots
```

`check:browser` serves `dist/`, drives headless Chrome (found via `CHROME_PATH`
or standard paths; skipped when absent unless `--require-chrome`) and asserts
the wasm playground boots and renders tokens, a shared malformed snippet shows
diagnostics, `/themes` renders 78 cards, `/grammars` is paginated, and status
and SEO metadata are present. Pass `--screenshots DIR` to capture visual
snapshots (CI uploads them as an artifact). Static gates avoid new heavy
dependencies.

## Deployment

Pushes to `main` build the site with GitHub Actions and deploy it to GitHub
Pages. The custom domain `www.semalume.org` is declared in `public/CNAME`.

## Links

- Organization: https://github.com/semalume
- Specifications: https://github.com/semalume/docs
- Grammars: https://github.com/semalume/grammars
- Themes: https://github.com/semalume/themes
