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

## Deployment

Pushes to `main` build the site with GitHub Actions and deploy it to GitHub
Pages. The custom domain `www.semalume.org` is declared in `public/CNAME`.

## Links

- Organization: https://github.com/semalume
- Specifications: https://github.com/semalume/docs
- Grammars: https://github.com/semalume/grammars
- Themes: https://github.com/semalume/themes
