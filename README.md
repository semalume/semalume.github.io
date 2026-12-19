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

## Deployment

Pushes to `main` build the site with GitHub Actions and deploy it to GitHub
Pages. The custom domain `www.semalume.org` is declared in `public/CNAME`.

## Links

- Organization: https://github.com/semalume
- Specifications: https://github.com/semalume/docs
- Grammars: https://github.com/semalume/grammars
- Themes: https://github.com/semalume/themes
