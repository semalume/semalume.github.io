#!/usr/bin/env node
// sync-grammars-receipts.mjs — snapshots the benchmark + conformance receipts
// published by semalume/grammars into this repository so /status can summarise
// them at build time (no network, no sibling checkout needed to build).
//
//   node scripts/sync-grammars-receipts.mjs             copy new/changed receipts
//   node scripts/sync-grammars-receipts.mjs --check     fail when the snapshot drifts
//
// Source defaults to the sibling checkout ../grammars/receipts; override with
// --source DIR. The snapshot lives in src/data/grammars-receipts/ (--dest DIR)
// and is summarised by scripts/build-status-receipts.mjs into
// src/data/site-receipts.json (drift-gated by `npm run check:receipts`).
//
// Files are only ever added or updated here. A snapshot file that no longer
// exists upstream is reported as `stale` and never deleted: removing source
// material needs an explicit owner decision.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const siteRoot = resolve(here, '..')
const workspaceRoot = resolve(siteRoot, '..')

function parseArgs(argv) {
  const options = {
    sourceDir: join(workspaceRoot, 'grammars', 'receipts'),
    destDir: join(siteRoot, 'src', 'data', 'grammars-receipts'),
    check: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--source') options.sourceDir = resolve(argv[++index])
    else if (arg === '--dest') options.destDir = resolve(argv[++index])
    else if (arg === '--check') options.check = true
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'usage: sync-grammars-receipts.mjs [--source DIR] [--dest DIR] [--check]',
      )
      process.exit(0)
    } else {
      throw new Error(`unknown argument: ${arg}`)
    }
  }
  return options
}

function listFiles(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (!existsSync(options.sourceDir)) {
    console.error(
      `sync-grammars-receipts: source receipts directory not found: ${options.sourceDir}\n` +
        'Pass --source DIR (a semalume/grammars checkout receipts directory).',
    )
    return 2
  }

  const sourceFiles = listFiles(options.sourceDir)
  if (sourceFiles.length === 0) {
    console.error(`sync-grammars-receipts: no receipt files in ${options.sourceDir}`)
    return 2
  }
  const snapshotFiles = listFiles(options.destDir)

  const added = []
  const updated = []
  const unchanged = []
  const drifted = []
  for (const file of sourceFiles) {
    const sourcePath = join(options.sourceDir, file)
    const destPath = join(options.destDir, file)
    const sourceBytes = readFileSync(sourcePath)
    const current = existsSync(destPath) ? readFileSync(destPath) : null
    if (current && current.equals(sourceBytes)) {
      unchanged.push(file)
      continue
    }
    const label = current ? 'updated' : 'added'
    ;(current ? updated : added).push(file)
    if (options.check) {
      drifted.push(`${file} (${label} upstream)`)
      continue
    }
    mkdirSync(dirname(destPath), { recursive: true })
    writeFileSync(destPath, sourceBytes)
  }

  const stale = snapshotFiles.filter((file) => !sourceFiles.includes(file))
  for (const file of stale) drifted.push(`${file} (stale in snapshot, absent upstream)`)

  for (const file of added) console.log(`  added    ${file}`)
  for (const file of updated) console.log(`  updated  ${file}`)
  for (const file of unchanged) console.log(`  unchanged ${file}`)
  for (const file of stale) console.log(`  stale    ${file} (kept; remove only on explicit owner approval)`)

  if (options.check) {
    if (drifted.length > 0) {
      console.error(
        `\nsync-grammars-receipts: snapshot drifted from ${options.sourceDir}:\n` +
          drifted.map((entry) => `  - ${entry}`).join('\n') +
          `\nrun \`npm run receipts:sync -- --source ${options.sourceDir}\` then \`npm run build:receipts\` and \`npm run build:benchmark-hub\``,
      )
      return 1
    }
    console.log(
      `\nsync-grammars-receipts: snapshot matches upstream (${unchanged.length} files)`,
    )
    return 0
  }

  const changed = added.length + updated.length
  console.log(
    `\nsync-grammars-receipts: ${changed} file(s) ${changed === 1 ? 'changed' : 'changed'}, ${unchanged.length} unchanged → ${options.destDir}` +
      (changed > 0 ? '\nnext: npm run build:receipts && npm run build:benchmark-hub && npm run check:receipts && npm run check:benchmark-hub' : ''),
  )
  return 0
}

try {
  process.exitCode = main()
} catch (error) {
  console.error(`sync-grammars-receipts: error: ${error.message}`)
  process.exitCode = 1
}
