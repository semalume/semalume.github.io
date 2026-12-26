#!/usr/bin/env node
// Verifies the published-bundle immutability invariant.
//
// 1. Compares src/data/published-bundles.json against the committed bundle
//    metadata + manifest/tarball bytes (independent of build-data-assets).
// 2. Runs `build-data-assets.mjs --verify` with the real lock (must pass).
// 3. Runs `--verify` with tampered locks (checksum, tarball digest, missing
//    version) and asserts the immutability guard rejects each mutation.
//
// Usage: node scripts/test-published-immutability.mjs

import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const siteRoot = resolve(here, '..')
const BUILD_SCRIPT = join(here, 'build-data-assets.mjs')
const LOCK_PATH = join(siteRoot, 'src', 'data', 'published-bundles.json')
const METADATA_PATH = join(siteRoot, 'src', 'data', 'data-distribution.json')

let failures = 0
let passed = 0

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function check(label, fn) {
  try {
    await fn()
    console.log(`  ok    ${label}`)
    passed += 1
  } catch (error) {
    console.error(`  FAIL  ${label}: ${error && error.message ? error.message : error}`)
    failures += 1
  }
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

const shaTag = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`

function runBuild(args) {
  try {
    return {
      ok: true,
      output: execFileSync(process.execPath, [BUILD_SCRIPT, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    }
  } catch (error) {
    return {
      ok: false,
      output: `${error.stdout || ''}${error.stderr || ''}${error.message || ''}`,
    }
  }
}

console.log('published-bundle immutability test\n')

const lock = readJson(LOCK_PATH)
const metadata = readJson(METADATA_PATH)

await check('lock file has semalume.published-bundles shape', () => {
  assert(lock.kind === 'semalume.published-bundles', `lock kind ${lock.kind}`)
  assert(Array.isArray(lock.bundles) && lock.bundles.length > 0, 'lock bundles array')
  const versions = lock.bundles.map((bundle) => bundle.bundle_version)
  assert(versions.includes('1.0.0'), `1.0.0 must be locked (got ${versions.join(', ')})`)
})

await check('locked 1.0.0 digests match committed bundle files', () => {
  const locked = lock.bundles.find((bundle) => bundle.bundle_version === '1.0.0')
  const manifestPath = join(siteRoot, 'public', 'data', 'bundles', '1.0.0', 'semalume.bundle.json')
  const tarballPath = join(siteRoot, 'public', 'data', 'bundles', '1.0.0.tar.gz')
  assert(existsSync(manifestPath), 'missing bundle manifest')
  assert(existsSync(tarballPath), 'missing bundle tarball')
  const manifestBytes = readFileSync(manifestPath)
  const tarballBytes = readFileSync(tarballPath)
  assert(locked.manifest_sha256 === shaTag(manifestBytes), 'manifest sha256 drifted')
  assert(locked.manifest_bytes === manifestBytes.length, 'manifest bytes drifted')
  assert(locked.tarball_sha256 === shaTag(tarballBytes), 'tarball sha256 drifted')
  assert(locked.tarball_bytes === tarballBytes.length, 'tarball bytes drifted')
  const manifest = JSON.parse(manifestBytes.toString('utf8'))
  assert(locked.checksum === manifest.checksum, 'canonical checksum drifted')
})

await check('lock matches data-distribution metadata', () => {
  for (const bundle of lock.bundles) {
    const recorded = metadata.bundles.find((entry) => entry.bundle_version === bundle.bundle_version)
    assert(recorded, `metadata missing bundle ${bundle.bundle_version}`)
    assert(recorded.checksum === bundle.checksum, `${bundle.bundle_version} checksum mismatch`)
    assert(recorded.manifest.sha256 === bundle.manifest_sha256, `${bundle.bundle_version} manifest sha mismatch`)
    assert(recorded.tarball.sha256 === bundle.tarball_sha256, `${bundle.bundle_version} tarball sha mismatch`)
  }
})

await check('build-data-assets --verify accepts the committed lock', () => {
  const result = runBuild(['--verify', '--published', LOCK_PATH])
  assert(result.ok, `verify failed: ${result.output.slice(0, 400)}`)
  assert(/published bundle immutability verified: 1\.0\.0/.test(result.output), `missing success line: ${result.output}`)
})

const tempDir = mkdtempSync(join(tmpdir(), 'semalume-immutability-'))
try {
  await check('tampered checksum in the lock is rejected', () => {
    const tampered = structuredClone(lock)
    tampered.bundles[0].checksum = `sha256:${'0'.repeat(64)}`
    const path = join(tempDir, 'tampered-checksum.json')
    writeFileSync(path, JSON.stringify(tampered, null, 2))
    const result = runBuild(['--verify', '--published', path])
    assert(!result.ok, 'verify should fail on a tampered checksum')
    assert(/immutable and its bytes changed/.test(result.output), `unexpected error: ${result.output.slice(0, 400)}`)
  })

  await check('tampered tarball digest in the lock is rejected', () => {
    const tampered = structuredClone(lock)
    tampered.bundles[0].tarball_sha256 = `sha256:${'1'.repeat(64)}`
    const path = join(tempDir, 'tampered-tarball.json')
    writeFileSync(path, JSON.stringify(tampered, null, 2))
    const result = runBuild(['--verify', '--published', path])
    assert(!result.ok, 'verify should fail on a tampered tarball digest')
    assert(/tarball_sha256/.test(result.output), `unexpected error: ${result.output.slice(0, 400)}`)
  })

  await check('unrecorded published bundle is rejected', () => {
    const tampered = structuredClone(lock)
    tampered.bundles = []
    const path = join(tempDir, 'missing-bundle.json')
    writeFileSync(path, JSON.stringify(tampered, null, 2))
    const result = runBuild(['--verify', '--published', path])
    assert(!result.ok, 'verify should reject a lock missing published bundle 1.0.0')
    assert(/not recorded|missing from the registry snapshot/.test(result.output), `unexpected error: ${result.output.slice(0, 400)}`)
  })
} finally {
  rmSync(tempDir, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failures} failed`)
if (failures > 0) process.exit(1)
