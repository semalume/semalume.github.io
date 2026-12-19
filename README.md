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

### Automated snapshot refresh and staleness

The `Refresh data snapshot` workflow (`.github/workflows/refresh-data.yml`)
downloads the latest `semalume-data` artifact from the grammars `registry`
workflow (or a specific `run_id` via `workflow_dispatch`, or a
`semalume-data-updated` `repository_dispatch` event), then runs:

```sh
node scripts/refresh-data-assets.mjs --source <extracted semalume-data dir>
node scripts/check-data-staleness.mjs --registry <dir>/index.json
```

`refresh-data-assets.mjs` validates the source tree, skips work when the
snapshot already matches (same registry version, bundle checksums, vocabulary
and artifact counts), otherwise regenerates `public/data/` +
`src/data/data-distribution.json` with `build-data-assets.mjs` and re-runs it
with `--verify` and `--check`. When files changed the workflow commits to the
`automated/data-snapshot-refresh` branch and opens or updates a pull request.

`check-data-staleness.mjs` (also `npm run check:staleness`, wired into the
build-check and deploy workflows) enforces the pinned-bundle policy by default:
the recorded registry/bundle checksums must match the generated files. Pass
`--registry FILE|DIR|URL` or `--registry-url URL` (or set
`SEMALUME_REGISTRY_URL`) to compare the snapshot with the latest registry and
fail when the snapshot lags it. Cross-repo dispatch needs the
`SITE_DISPATCH_TOKEN` secret on the grammars repository (optional; a missing
secret skips the dispatch and the refresh workflow still works via
`workflow_dispatch`).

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
to the registry (for example `parg`, `sema`, `pubid`, `lml`) — they appear on
the site with no code changes. Without the sibling grammars corpus the script
keeps the existing `samples.json` unchanged; languages without a sample fall
back to a short placeholder comment at runtime.

## Deployment

Pushes to `main` build the site with GitHub Actions and deploy it to GitHub
Pages. The custom domain `www.semalume.org` is declared in `public/CNAME`.

## Links

- Organization: https://github.com/semalume
- Specifications: https://github.com/semalume/docs
- Grammars: https://github.com/semalume/grammars
- Themes: https://github.com/semalume/themes
