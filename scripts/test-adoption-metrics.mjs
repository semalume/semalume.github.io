#!/usr/bin/env node
// Fixture-driven tests for the adoption metrics snapshot.
//
//   1. The committed snapshot passes `--check`.
//   2. A fixture normalises deterministically into the documented schema
//      (registry windows, release asset sums, sorted referrers).
//   3. Missing traffic is recorded as unavailable instead of inventing zeros.
//   4. Invalid API payloads fail without overwriting the output file.
//   5. `--check` rejects tampered or missing snapshots.
//
// Usage: node scripts/test-adoption-metrics.mjs

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const siteRoot = resolve(here, '..')
const SCRIPT = join(here, 'refresh-adoption-metrics.mjs')
const SNAPSHOT_PATH = join(siteRoot, 'src', 'data', 'adoption-metrics.json')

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

function run(args) {
  try {
    return {
      ok: true,
      output: execFileSync(process.execPath, [SCRIPT, ...args], {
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

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))

function fixture(overrides = {}) {
  return {
    generated_at: '2026-12-31T00:00:00.000Z',
    registries: {
      npm: { downloads: 100, start: '2026-12-01', end: '2026-12-30', package: 'semalume' },
      pypi: { data: { last_day: 5, last_week: 20, last_month: 80 }, package: 'semalume', type: 'recent_downloads' },
      rubygems: { name: 'semalume', downloads: 5000, version: '0.1.0', version_created_at: '2026-12-01T00:00:00.000Z' },
      crates: {
        crate: { id: 'semalume', downloads: 40, recent_downloads: 30, newest_version: '0.1.0', num_versions: 3 },
      },
    },
    releases: {
      'semalume-rs': [
        { tag_name: 'v0.1.0', published_at: '2026-12-01T00:00:00Z', assets: [{ download_count: 2 }, { download_count: 3 }] },
        { tag_name: 'v0.0.9', published_at: '2026-11-01T00:00:00Z', assets: [{ download_count: 1 }] },
      ],
      'semalume-ruby': [{ tag_name: 'v0.1.0', published_at: '2026-12-02T00:00:00Z', assets: [{ download_count: 4 }] }],
      'semalume-py': [{ tag_name: 'v0.1.0', published_at: '2026-12-03T00:00:00Z', assets: [] }],
      'semalume-ts': [{ tag_name: 'v0.1.0', published_at: '2026-12-04T00:00:00Z', assets: [{ download_count: 6 }] }],
    },
    traffic: {
      views: { count: 10, uniques: 8 },
      referrers: [
        { referrer: 'github.com', count: 4, uniques: 3 },
        { referrer: 'news.ycombinator.com', count: 6, uniques: 5 },
      ],
    },
    ...overrides,
  }
}

console.log('adoption metrics test\n')

await check('committed adoption snapshot passes --check', () => {
  const result = run(['--check'])
  assert(result.ok, `--check failed: ${result.output.slice(0, 400)}`)
  assert(/adoption metrics snapshot valid/.test(result.output), result.output)
})

const tempRoot = mkdtempSync(join(tmpdir(), 'semalume-adoption-'))
try {
  await check('fixture normalises deterministically into the documented schema', () => {
    const fixturePath = join(tempRoot, 'fixture.json')
    writeFileSync(fixturePath, JSON.stringify(fixture(), null, 2) + '\n')
    const outA = join(tempRoot, 'a.json')
    const outB = join(tempRoot, 'b.json')
    const first = run(['--fixture', fixturePath, '--output', outA])
    assert(first.ok, `fixture run failed: ${first.output.slice(0, 400)}`)
    const second = run(['--fixture', fixturePath, '--output', outB])
    assert(second.ok, `second run failed: ${second.output.slice(0, 400)}`)
    assert(readFileSync(outA).equals(readFileSync(outB)), 'fixture output is not deterministic')
    const snapshot = readJson(outA)
    assert(snapshot.kind === 'semalume.adoption-metrics', `kind ${snapshot.kind}`)
    assert(snapshot.generated_at === '2026-12-31T00:00:00.000Z', `generated_at ${snapshot.generated_at}`)
    assert(snapshot.privacy.tracking === false && snapshot.privacy.cookies === false, 'privacy flags must be false')
    const byId = Object.fromEntries(snapshot.registries.map((entry) => [entry.id, entry]))
    assert(byId.npm.downloads === 100 && byId.npm.metric === 'last-30-days', 'npm normalisation failed')
    assert(byId.pypi.downloads === 80 && byId.pypi.last_day === 5 && byId.pypi.last_week === 20, 'PyPI normalisation failed')
    assert(byId.rubygems.downloads === 5000 && byId.rubygems.metric === 'all-time', 'RubyGems normalisation failed')
    assert(byId.crates.downloads === 30 && byId.crates.all_time_downloads === 40 && byId.crates.versions === 3, 'crates normalisation failed')
    assert(snapshot.releases.total_downloads === 16, `release total ${snapshot.releases.total_downloads}`)
    assert(snapshot.releases.repos[0].latest_tag === 'v0.1.0', 'latest release tag not selected')
    assert(snapshot.releases.repos[0].releases === 2 && snapshot.releases.repos[0].downloads === 6, 'repo aggregation failed')
    assert(snapshot.site_traffic.available === true, 'traffic should be available')
    assert(snapshot.site_traffic.views === 10 && snapshot.site_traffic.unique_visitors === 8, 'traffic views failed')
    assert(snapshot.site_traffic.referrers[0].referrer === 'news.ycombinator.com', 'referrers must be sorted by count')
    assert(snapshot.site_traffic.referrers[1].referrer === 'github.com', 'referrer order failed')
    const checked = run(['--check', '--output', outA])
    assert(checked.ok, `generated snapshot should pass --check: ${checked.output.slice(0, 300)}`)
  })

  await check('missing traffic is recorded as unavailable', () => {
    const fixturePath = join(tempRoot, 'fixture-no-traffic.json')
    writeFileSync(
      fixturePath,
      JSON.stringify(fixture({ traffic: null, traffic_error: 'HTTP 403 from traffic API' }), null, 2) + '\n',
    )
    const out = join(tempRoot, 'no-traffic.json')
    const result = run(['--fixture', fixturePath, '--output', out])
    assert(result.ok, `fixture run failed: ${result.output.slice(0, 400)}`)
    const snapshot = readJson(out)
    assert(snapshot.site_traffic.available === false, 'traffic must be unavailable')
    assert(snapshot.site_traffic.views === null && snapshot.site_traffic.unique_visitors === null, 'traffic values must be null')
    assert(snapshot.site_traffic.referrers.length === 0, 'referrers must be empty')
    assert(/HTTP 403/.test(snapshot.site_traffic.detail), `detail ${snapshot.site_traffic.detail}`)
    assert(run(['--check', '--output', out]).ok, 'unavailable-traffic snapshot must still validate')
  })

  await check('invalid API payloads fail without overwriting the output', () => {
    const broken = fixture()
    broken.registries.npm.downloads = -5
    const fixturePath = join(tempRoot, 'fixture-broken.json')
    writeFileSync(fixturePath, JSON.stringify(broken, null, 2) + '\n')
    const out = join(tempRoot, 'sentinel.json')
    writeFileSync(out, '{"sentinel":true}\n')
    const result = run(['--fixture', fixturePath, '--output', out])
    assert(!result.ok, 'invalid fixture must fail')
    assert(readFileSync(out, 'utf8') === '{"sentinel":true}\n', 'invalid fixture must not overwrite the output')

    const missing = fixture()
    delete missing.registries.crates
    writeFileSync(fixturePath, JSON.stringify(missing, null, 2) + '\n')
    const result2 = run(['--fixture', fixturePath, '--output', out])
    assert(!result2.ok, 'missing registry response must fail')
    assert(readFileSync(out, 'utf8') === '{"sentinel":true}\n', 'failed run must not overwrite the output')
  })

  await check('--check rejects tampered snapshots', () => {
    const tampered = readJson(SNAPSHOT_PATH)
    tampered.registries[0].downloads = -1
    const path = join(tempRoot, 'tampered.json')
    writeFileSync(path, JSON.stringify(tampered, null, 2) + '\n')
    const result = run(['--check', '--output', path])
    assert(!result.ok, 'negative downloads must fail --check')
    assert(/non-negative integer/.test(result.output), `unexpected error: ${result.output.slice(0, 300)}`)

    const tamperedTotal = readJson(SNAPSHOT_PATH)
    tamperedTotal.releases.total_downloads = 1
    writeFileSync(path, JSON.stringify(tamperedTotal, null, 2) + '\n')
    const totalResult = run(['--check', '--output', path])
    assert(!totalResult.ok, 'mismatched release total must fail --check')

    const missingPath = join(tempRoot, 'does-not-exist.json')
    const missingResult = run(['--check', '--output', missingPath])
    assert(!missingResult.ok, 'missing snapshot must fail --check')
    assert(!existsSync(missingPath), '--check must not create files')
  })
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failures} failed`)
if (failures > 0) process.exit(1)
