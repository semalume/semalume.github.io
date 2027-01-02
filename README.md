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

### Published snapshot lock

`src/data/published-bundles.json` records the canonical manifest checksum plus
the manifest and tarball digests/byte counts of the currently published bundle
snapshot. `build-data-assets.mjs` in `--verify`/`--check` mode (and
`check-data-staleness.mjs`) fails when the committed snapshot drifts from the
lock. Build mode re-records the lock from the source registry snapshot it has
just validated; the refresh workflow only builds from the attested canonical
`semalume-data` artifact, so publishing a new canonical data build does not
require mutating a published snapshot in place.

```sh
# Negative tests: tampered checksum/tarball/missing-lock entries are rejected.
npm run check:immutability
```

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
`src/data/data-distribution.json` (and re-records the snapshot lock in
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

## Benchmark comparison hub, case studies, and adoption metrics

The `/benchmarks/` comparison hub, `/case-studies/` implementation stories,
and `/adoption/` metrics panel are generated from checked-in receipts and
snapshots — no number on those pages is hand-copied.

```sh
# Generate src/data/benchmark-hub.json + public/receipts/* + /receipts/index.json
npm run build:benchmark-hub

# Drift gate: hub data and downloadable receipt copies must match the snapshots
npm run check:benchmark-hub
npm run check:benchmark-hub:test

# Validate the adoption metrics snapshot / run the fixture-driven guards
npm run check:adoption
npm run check:adoption:test

# Refresh the adoption snapshot from public APIs (network; see below)
npm run refresh:adoption
```

`scripts/build-benchmark-hub.mjs` reads `src/data/site-receipts.json` (which
must have passed its checks), the raw snapshots under
`src/data/grammars-receipts/` and `src/data/runtime-receipts/`,
`src/data/adoption-metrics.json`, and `src/data/data-distribution.json`. It
writes:

- `src/data/benchmark-hub.json` — the normalised hub dataset: provenance
  (measured-at, machine, load average, `quiet_host` + threshold, methodology
  labels, limitations, waivers, skipped combinations), peer coverage axes,
  fresh-process CLI tokenization rows (Semalume vs Pygments, Rouge, tree-sitter,
  Shiki, Syntect), warm in-process rows, in-process engine rows (incl.
  TypeScript/wasm, Prism, Lezer), memory (peak RSS / RSS snapshot), incremental
  reparse, cold start + four-runtime JSON, agent code-intelligence workloads
  (correctness, tool calls, context bytes, estimated tokens, latency vs a
  grep-style baseline), payload/bundle sizes, parity and conformance summaries,
  and runtime optimizations/capabilities. Axes without a checked-in receipt
  are emitted as `no-receipt` entries and the page publishes no numbers for
  them.
- `public/receipts/<file>` — byte-identical copies of every receipt snapshot
  (grammars, parity, conformance, runtime optimizations, and the adoption
  snapshot), linked from the hub with their pinned SHA-256.
- `public/receipts/index.json` — the receipt manifest (label, section, kind,
  measured-at, bytes, sha256, source URL).

`prebuild` runs `build-benchmark-hub.mjs` after `build-status-receipts.mjs`, so
builds regenerate the hub from the fresh receipts; the check workflow, deploy
workflow, and `check:all` run `check:benchmark-hub` and its negative tests.
The `Refresh data snapshot` workflow also rebuilds the hub and includes
`src/data/benchmark-hub.json` and `public/receipts/index.json` in its PR when
the site receipt digest changes. `scripts/test-benchmark-hub.mjs` proves that
tampered receipt copies, extra files (never deleted), drifted snapshots, failed
site-receipt checks, and unrecognised receipt files all fail the gate.

`/case-studies/` renders five implementation stories (AI agents, editors &
IDEs, documentation portals, technical publishing, language platforms) from
`src/data/site-receipts.json`, `src/data/data-distribution.json`, and
`site-budgets.json`, with copy-ready quickstarts (`src/components/CodeBlock.astro`,
copy buttons + live status) and links to docs/repos. Budget figures are
labelled as CI ceilings, not measurements.

`/adoption/` renders `src/data/adoption-metrics.json` (kind
`semalume.adoption-metrics`): aggregate download counts for npm (last 30 days),
PyPI (last 30 days), RubyGems (all-time) and crates.io (last 90 days), GitHub
release asset downloads per runtime repo, and the 14-day GitHub Pages traffic /
referrer aggregate. `scripts/refresh-adoption-metrics.mjs` fetches these
public APIs server-side (no cookies, no client analytics, no tracking pixels,
no IP storage) and normalises them deterministically; `--fixture FILE` runs the
same normalisation offline for tests, and `--check` validates the committed
snapshot without network. The scheduled `Refresh adoption metrics` workflow
(`.github/workflows/refresh-adoption.yml`) runs the refresh, validates it,
rebuilds `public/receipts/adoption-metrics.json` + `public/receipts/index.json`
with `build-benchmark-hub.mjs`, and opens or updates
`automated/adoption-metrics-refresh` when a count changes. It uses
`SEMALUME_CI_PAT_TOKEN` (the semalume-ci token; read traffic API, push
branches, open PRs) and degrades to a notice when the secret is absent. The
snapshot also publishes its source endpoint list, and `/privacy/` documents the
policy.

The JSON-LD for the new pages is emitted through the `Base` layout: `Dataset` +
`FAQPage` + `WebPage` on `/benchmarks/`, `CollectionPage` + `ItemList` +
`TechArticle` on `/case-studies/`, and `Dataset` + `WebPage` on `/adoption/`.
All three routes are required by `site-conformance-check.mjs` (content checks +
sitemap membership), included in `scripts/check-a11y.mjs` (table captions/scoped
headers, copy-button accessibility, privacy statement, JSON-LD),
`scripts/check-perf.mjs` budgets, `scripts/browser-smoke.mjs` DOM assertions and
screenshots, and the `site-budgets.json` axe/perf page lists.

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
npm run check:budgets   # axe light/dark, LCP/CLS/TBT, wasm payload/startup/memory budgets
```

`check:browser` serves `dist/`, drives headless Chrome (found via `CHROME_PATH`
or standard paths; skipped when absent unless `--require-chrome`) and asserts
the wasm playground boots and renders tokens, a shared malformed snippet shows
diagnostics, `/themes` renders 78 cards, `/grammars` is paginated, and status
and SEO metadata are present. Pass `--screenshots DIR` to capture visual
snapshots (CI uploads them as an artifact). Static gates avoid new heavy
dependencies.

### Accessibility, performance, and wasm budgets

`check:budgets` (`scripts/check-browser-budgets.mjs`, issue #84) is the blocking
browser budget gate. It serves `dist/` with gzip transfer encoding and drives
headless Chrome over the DevTools protocol (no browser automation dependency;
the only added package is `axe-core`). Budgets live in `site-budgets.json`:

```sh
npm run check:budgets                                             # payload + browser phases
npm run check:budgets -- --require-chrome --receipts .artifacts/budgets
npm run check:budgets -- --only a11y --runs 1                     # iterate on one phase
```

What it gates:

- **Accessibility**: axe-core WCAG 2.0/2.1/2.2 A + AA on `/`, `/playground/`,
  `/grammars/`, `/themes/`, `/benchmarks/`, `/case-studies/`, and `/adoption/` in
  light and dark modes at desktop and mobile viewports; plus a keyboard focus walk (every stop needs a visible focus
  indicator, no traps — the playground editor releases Tab indentation on
  Escape), reduced-motion computed styles, and 16px mobile input font sizes.
  Registry theme previews (`.theme-preview` on `/themes/`) render upstream
  palettes, so they are excluded from the blocking contrast rule and tracked
  by a ratchet (`max_low_contrast_themes`) that forbids new low-contrast
  previews while existing palettes are fixed separately.
- **Performance**: a Lighthouse-mobile-equivalent profile (4x CPU throttle,
  150 ms RTT, 1.638 Mbps down / 0.75 Mbps up, 412x823 @1.75, gzip transfer)
  gating LCP (<= 2.5 s), CLS (<= 0.1), and TBT on the key pages, using
  the median of repeated runs.
- **Wasm payload / startup / memory**: raw and gzip wasm size, glue, registry
  index, and playground boot transfer bytes; first-highlight latency and wasm
  instantiation (4x CPU, localhost); warm runtime init, first-token tokenize,
  and render timing; wasm linear memory after boot and after loading the ruby
  grammar; and post-GC JS heap.

Every run writes machine-readable receipts (`site-budgets.json` and a
Markdown summary) to `--receipts DIR` (default `.artifacts/budgets`), appends
the summary to the GitHub step summary, and CI uploads it as the
`budget-receipts` artifact (light/dark desktop + mobile screenshots join the
`visual-snapshots` artifact). Budgets gate the medians; update
`site-budgets.json` deliberately when a wasm, runtime, or data change
intentionally moves a budget.

## Deployment

Pushes to `main` build the site with GitHub Actions and deploy it to GitHub
Pages. The custom domain `www.semalume.org` is declared in `public/CNAME`.

## Links

- Organization: https://github.com/semalume
- Specifications: https://github.com/semalume/docs
- Grammars: https://github.com/semalume/grammars
- Themes: https://github.com/semalume/themes
