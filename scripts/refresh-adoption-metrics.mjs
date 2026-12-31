#!/usr/bin/env node
// refresh-adoption-metrics.mjs — builds the public adoption snapshot for the
// /adoption page and the adoption receipt under public/receipts/.
//
//   node scripts/refresh-adoption-metrics.mjs                 fetch + write snapshot
//   node scripts/refresh-adoption-metrics.mjs --fixture FILE  normalise a fixture (offline/tests)
//   node scripts/refresh-adoption-metrics.mjs --check         validate the committed snapshot
//
// Privacy: this script fetches aggregate counts server-side (in CI or on a
// maintainer's machine) from public package-registry APIs and the GitHub REST
// API. The site itself runs no analytics, sets no cookies and loads no
// third-party scripts. No per-user data is requested, stored, or published.
//
// Registry APIs:
//   npm        https://api.npmjs.org/downloads/point/last-month/semalume
//   PyPI       https://pypistats.org/api/packages/semalume/recent
//   RubyGems   https://rubygems.org/api/v1/gems/semalume.json
//   crates.io  https://crates.io/api/v1/crates/semalume
// GitHub APIs (aggregate only):
//   releases   https://api.github.com/repos/semalume/<repo>/releases
//   traffic    https://api.github.com/repos/semalume/semalume.github.io/traffic/{views,popular/referrers}
//              (14-day aggregate; requires a token with push access; optional)

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const siteRoot = resolve(here, '..')
const DEFAULT_OUTPUT = join(siteRoot, 'src', 'data', 'adoption-metrics.json')
const TRAFFIC_REPO = 'semalume/semalume.github.io'
const RELEASE_REPOS = ['semalume-rs', 'semalume-ruby', 'semalume-py', 'semalume-ts']
const TRAFFIC_WINDOW_DAYS = 14

const ENDPOINTS = {
  npm: 'https://api.npmjs.org/downloads/point/last-month/semalume',
  pypi: 'https://pypistats.org/api/packages/semalume/recent',
  rubygems: 'https://rubygems.org/api/v1/gems/semalume.json',
  crates: 'https://crates.io/api/v1/crates/semalume',
}

const SOURCES = [
  { id: 'npm', label: 'npm downloads (last 30 days)', url: ENDPOINTS.npm },
  { id: 'pypi', label: 'PyPI downloads (pypistats recent)', url: ENDPOINTS.pypi },
  { id: 'rubygems', label: 'RubyGems gem metadata (all-time downloads)', url: ENDPOINTS.rubygems },
  { id: 'crates', label: 'crates.io crate metadata', url: ENDPOINTS.crates },
  ...RELEASE_REPOS.map((repo) => ({
    id: `releases:${repo}`,
    label: `GitHub release asset downloads (${repo})`,
    url: `https://api.github.com/repos/semalume/${repo}/releases`,
  })),
  { id: 'traffic:views', label: `GitHub Pages traffic views (${TRAFFIC_WINDOW_DAYS}-day aggregate)`, url: `https://api.github.com/repos/${TRAFFIC_REPO}/traffic/views` },
  { id: 'traffic:referrers', label: `GitHub Pages referrers (${TRAFFIC_WINDOW_DAYS}-day aggregate)`, url: `https://api.github.com/repos/${TRAFFIC_REPO}/traffic/popular/referrers` },
]

const PRIVACY = {
  tracking: false,
  cookies: false,
  client_analytics: false,
  ip_storage: false,
  note: 'Aggregate counts fetched server-side from public package-registry APIs and the GitHub REST API. No cookies, client-side analytics, tracking pixels, or IP storage.',
}

function parseArgs(argv) {
  const options = { output: DEFAULT_OUTPUT, fixture: null, check: false, timeout: 20000, help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--output') options.output = resolve(argv[++index])
    else if (arg === '--fixture') options.fixture = resolve(argv[++index])
    else if (arg === '--check') options.check = true
    else if (arg === '--timeout') options.timeout = Number.parseInt(argv[++index], 10)
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

function nonNegativeInt(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label}: expected a non-negative number, got ${JSON.stringify(value)}`)
  }
  return Math.round(value)
}

function optionalString(value, label) {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw new Error(`${label}: expected a string, got ${JSON.stringify(value)}`)
  return value
}

function githubHeaders(token) {
  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': 'semalume-site-adoption/1.0 (+https://www.semalume.org/)',
    'x-github-api-version': '2022-11-28',
  }
  if (token) headers.authorization = `Bearer ${token}`
  return headers
}

async function fetchJson(url, { timeout, headers = {}, attempts = 2 } = {}) {
  let lastError = null
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
      const response = await fetch(url, {
        headers: { accept: 'application/json', 'user-agent': 'semalume-site-adoption/1.0 (+https://www.semalume.org/)', ...headers },
        signal: controller.signal,
      })
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status} from ${url}`)
        error.status = response.status
        error.retryable = response.status >= 500 || response.status === 429
        throw error
      }
      return await response.json()
    } catch (error) {
      lastError = error
      if (attempt < attempts && error.retryable) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 400 * attempt))
        continue
      }
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
  throw lastError
}

async function fetchReleases(repo, token, timeout) {
  const releases = []
  for (let page = 1; page <= 10; page += 1) {
    const url = `https://api.github.com/repos/semalume/${repo}/releases?per_page=100&page=${page}`
    const batch = await fetchJson(url, { timeout, headers: githubHeaders(token) })
    if (!Array.isArray(batch)) throw new Error(`${url}: expected an array of releases`)
    releases.push(...batch)
    if (batch.length < 100) break
  }
  return releases
}

async function fetchLiveRaw(options) {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || ''
  const registries = {}
  for (const id of Object.keys(ENDPOINTS)) {
    registries[id] = await fetchJson(ENDPOINTS[id], {
      timeout: options.timeout,
      headers: id === 'crates' ? { accept: 'application/json' } : {},
    })
  }
  const releases = {}
  for (const repo of RELEASE_REPOS) {
    releases[repo] = await fetchReleases(repo, token, options.timeout)
  }
  let traffic = null
  let trafficError = null
  if (!token) {
    trafficError = 'no GitHub token available for the traffic API'
  } else {
    try {
      const views = await fetchJson(`https://api.github.com/repos/${TRAFFIC_REPO}/traffic/views`, {
        timeout: options.timeout,
        headers: githubHeaders(token),
        attempts: 1,
      })
      const referrers = await fetchJson(`https://api.github.com/repos/${TRAFFIC_REPO}/traffic/popular/referrers`, {
        timeout: options.timeout,
        headers: githubHeaders(token),
        attempts: 1,
      })
      traffic = { views, referrers }
    } catch (error) {
      trafficError = error.message || String(error)
    }
  }
  return { generated_at: new Date().toISOString(), registries, releases, traffic, traffic_error: trafficError }
}

function normalizeRaw(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('adoption fixture must be a JSON object')
  const generatedAt = optionalString(raw.generated_at, 'generated_at') || new Date().toISOString()
  const registriesRaw = raw.registries || {}
  const releasesRaw = raw.releases || {}

  const npm = registriesRaw.npm
  if (!npm || typeof npm !== 'object') throw new Error('missing npm registry response')
  const pypi = registriesRaw.pypi
  if (!pypi || typeof pypi !== 'object') throw new Error('missing PyPI registry response')
  const rubygems = registriesRaw.rubygems
  if (!rubygems || typeof rubygems !== 'object') throw new Error('missing RubyGems registry response')
  const crates = registriesRaw.crates
  if (!crates || typeof crates !== 'object' || !crates.crate) throw new Error('missing crates.io registry response')

  const registries = [
    {
      id: 'npm',
      label: 'npm',
      package: 'semalume',
      url: 'https://www.npmjs.com/package/semalume',
      metric: 'last-30-days',
      metric_label: 'Last 30 days',
      downloads: nonNegativeInt(npm.downloads, 'npm.downloads'),
      period_start: optionalString(npm.start, 'npm.start'),
      period_end: optionalString(npm.end, 'npm.end'),
      source_url: ENDPOINTS.npm,
    },
    {
      id: 'pypi',
      label: 'PyPI',
      package: 'semalume',
      url: 'https://pypi.org/project/semalume/',
      metric: 'last-30-days',
      metric_label: 'Last 30 days',
      downloads: nonNegativeInt(pypi.data?.last_month, 'pypi.last_month'),
      last_day: nonNegativeInt(pypi.data?.last_day, 'pypi.last_day'),
      last_week: nonNegativeInt(pypi.data?.last_week, 'pypi.last_week'),
      source_url: ENDPOINTS.pypi,
    },
    {
      id: 'rubygems',
      label: 'RubyGems',
      package: 'semalume',
      url: 'https://rubygems.org/gems/semalume',
      metric: 'all-time',
      metric_label: 'All-time',
      downloads: nonNegativeInt(rubygems.downloads, 'rubygems.downloads'),
      latest_version: optionalString(rubygems.version, 'rubygems.version'),
      latest_released_at: optionalString(rubygems.version_created_at, 'rubygems.version_created_at'),
      source_url: ENDPOINTS.rubygems,
    },
    {
      id: 'crates',
      label: 'crates.io',
      package: 'semalume',
      url: 'https://crates.io/crates/semalume',
      metric: 'last-90-days',
      metric_label: 'Last 90 days',
      downloads: nonNegativeInt(crates.crate.recent_downloads, 'crates.recent_downloads'),
      all_time_downloads: nonNegativeInt(crates.crate.downloads, 'crates.downloads'),
      versions: nonNegativeInt(
        crates.crate.num_versions ?? (Array.isArray(crates.crate.versions) ? crates.crate.versions.length : 0),
        'crates.num_versions',
      ),
      latest_version: optionalString(crates.crate.newest_version, 'crates.newest_version'),
      source_url: ENDPOINTS.crates,
    },
  ]

  const repos = []
  let releaseTotal = 0
  for (const repo of RELEASE_REPOS) {
    const releases = releasesRaw[repo]
    if (!Array.isArray(releases)) throw new Error(`missing release list for ${repo}`)
    let downloads = 0
    let latest = null
    for (const release of releases) {
      if (!release || typeof release !== 'object') throw new Error(`${repo}: invalid release entry`)
      for (const asset of release.assets || []) {
        downloads += nonNegativeInt(asset.download_count ?? 0, `${repo}: asset download_count`)
      }
      if (!latest || String(release.published_at || '') > String(latest.published_at || '')) latest = release
    }
    releaseTotal += downloads
    repos.push({
      repo: `semalume/${repo}`,
      releases: releases.length,
      downloads,
      latest_tag: latest ? optionalString(latest.tag_name, `${repo}.latest.tag_name`) : null,
      latest_published_at: latest ? optionalString(latest.published_at, `${repo}.latest.published_at`) : null,
      source_url: `https://api.github.com/repos/semalume/${repo}/releases`,
    })
  }

  let siteTraffic
  const traffic = raw.traffic
  if (traffic && traffic.views && Array.isArray(traffic.referrers)) {
    const referrers = traffic.referrers
      .map((entry) => ({
        referrer: optionalString(entry.referrer, 'referrer.referrer') || '',
        count: nonNegativeInt(entry.count, 'referrer.count'),
        uniques: nonNegativeInt(entry.uniques ?? 0, 'referrer.uniques'),
      }))
      .sort((a, b) => b.count - a.count || (a.referrer < b.referrer ? -1 : a.referrer > b.referrer ? 1 : 0))
    siteTraffic = {
      available: true,
      window_days: TRAFFIC_WINDOW_DAYS,
      views: nonNegativeInt(traffic.views.count, 'traffic.views.count'),
      unique_visitors: nonNegativeInt(traffic.views.uniques, 'traffic.views.uniques'),
      referrers,
      detail: `GitHub Pages ${TRAFFIC_WINDOW_DAYS}-day aggregate traffic and referrers reported by the GitHub REST API.`,
    }
  } else {
    siteTraffic = {
      available: false,
      window_days: TRAFFIC_WINDOW_DAYS,
      views: null,
      unique_visitors: null,
      referrers: [],
      detail:
        optionalString(raw.traffic_error, 'traffic_error') ||
        'GitHub traffic API data is unavailable for this snapshot (token missing or insufficient permissions).',
    }
  }

  return {
    kind: 'semalume.adoption-metrics',
    schema_version: '1.0.0',
    generated_at: generatedAt,
    methodology:
      'Aggregate download and referrer counts fetched server-side from public package-registry APIs and the GitHub REST API. ' +
      'Counts are not deduplicated across registries and include mirror, CI and automated downloads.',
    privacy: PRIVACY,
    registries,
    releases: { total_downloads: releaseTotal, repos },
    site_traffic: siteTraffic,
    sources: SOURCES,
    refresh: {
      workflow: '.github/workflows/refresh-adoption.yml',
      command: 'npm run refresh:adoption',
    },
  }
}

function validateSnapshot(snapshot) {
  const problems = []
  const require = (condition, message) => {
    if (!condition) problems.push(message)
  }
  require(snapshot && snapshot.kind === 'semalume.adoption-metrics', 'kind must be semalume.adoption-metrics')
  require(snapshot?.schema_version === '1.0.0', 'schema_version must be 1.0.0')
  require(typeof snapshot?.generated_at === 'string' && !Number.isNaN(Date.parse(snapshot.generated_at)), 'generated_at must be an ISO timestamp')
  require(snapshot?.privacy?.tracking === false, 'privacy.tracking must be false')
  require(snapshot?.privacy?.cookies === false, 'privacy.cookies must be false')
  const expectedRegistryIds = ['npm', 'pypi', 'rubygems', 'crates']
  const registryIds = Array.isArray(snapshot?.registries) ? snapshot.registries.map((entry) => entry.id) : []
  require(JSON.stringify(registryIds) === JSON.stringify(expectedRegistryIds), `registries must be ${expectedRegistryIds.join(', ')}`)
  for (const registry of snapshot?.registries || []) {
    require(typeof registry.label === 'string' && registry.label.length > 0, `${registry.id}: label missing`)
    require(Number.isInteger(registry.downloads) && registry.downloads >= 0, `${registry.id}: downloads must be a non-negative integer`)
    require(typeof registry.metric_label === 'string' && registry.metric_label.length > 0, `${registry.id}: metric_label missing`)
    require(typeof registry.source_url === 'string' && registry.source_url.startsWith('https://'), `${registry.id}: source_url missing`)
  }
  const expectedRepos = RELEASE_REPOS.map((repo) => `semalume/${repo}`)
  const repoIds = Array.isArray(snapshot?.releases?.repos) ? snapshot.releases.repos.map((entry) => entry.repo) : []
  require(JSON.stringify(repoIds) === JSON.stringify(expectedRepos), `release repos must be ${expectedRepos.join(', ')}`)
  let summed = 0
  for (const repo of snapshot?.releases?.repos || []) {
    require(Number.isInteger(repo.downloads) && repo.downloads >= 0, `${repo.repo}: downloads must be a non-negative integer`)
    require(Number.isInteger(repo.releases) && repo.releases >= 0, `${repo.repo}: releases must be a non-negative integer`)
    summed += repo.downloads || 0
  }
  require(snapshot?.releases?.total_downloads === summed, 'releases.total_downloads must equal the sum of repo downloads')
  require(typeof snapshot?.site_traffic?.available === 'boolean', 'site_traffic.available must be a boolean')
  require(Array.isArray(snapshot?.site_traffic?.referrers), 'site_traffic.referrers must be an array')
  if (snapshot?.site_traffic?.available) {
    require(Number.isInteger(snapshot.site_traffic.views) && snapshot.site_traffic.views >= 0, 'site_traffic.views must be a non-negative integer')
    require(Number.isInteger(snapshot.site_traffic.unique_visitors) && snapshot.site_traffic.unique_visitors >= 0, 'site_traffic.unique_visitors must be a non-negative integer')
  }
  require(Array.isArray(snapshot?.sources) && snapshot.sources.length > 0, 'sources must list the public endpoints')
  return problems
}

function writeSnapshot(options) {
  const run = async () => {
    const raw = options.fixture
      ? JSON.parse(readFileSync(options.fixture, 'utf8'))
      : await fetchLiveRaw(options)
    const snapshot = normalizeRaw(raw)
    const problems = validateSnapshot(snapshot)
    if (problems.length > 0) throw new Error(`normalized snapshot is invalid: ${problems.join('; ')}`)
    writeFileSync(options.output, JSON.stringify(snapshot, null, 2) + '\n')
    const names = snapshot.registries.map((entry) => `${entry.id}=${entry.downloads}`).join(', ')
    console.log(
      `adoption metrics: ${names}, releases=${snapshot.releases.total_downloads}, ` +
        `traffic=${snapshot.site_traffic.available ? `${snapshot.site_traffic.views} views` : 'unavailable'} → ${options.output}`,
    )
  }
  return run()
}

function checkSnapshot(options) {
  if (!existsSync(options.output)) {
    console.error(`adoption metrics snapshot not found: ${options.output}`)
    return 1
  }
  let snapshot
  try {
    snapshot = JSON.parse(readFileSync(options.output, 'utf8'))
  } catch (error) {
    console.error(`adoption metrics snapshot is not valid JSON: ${error.message}`)
    return 1
  }
  const problems = validateSnapshot(snapshot)
  if (problems.length > 0) {
    console.error('adoption metrics snapshot is invalid:')
    for (const problem of problems) console.error(`  - ${problem}`)
    return 1
  }
  console.log(
    `adoption metrics snapshot valid: generated_at ${snapshot.generated_at}, ` +
      `${snapshot.registries.length} registries, ${snapshot.releases.repos.length} release repos`,
  )
  return 0
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(
      'usage: refresh-adoption-metrics.mjs [--output FILE] [--fixture FILE] [--check] [--timeout MS]',
    )
    return 0
  }
  if (options.check) return checkSnapshot(options)
  await writeSnapshot(options)
  return 0
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((error) => {
    console.error(`refresh-adoption-metrics: error: ${error.message}`)
    process.exitCode = 1
  })
