#!/usr/bin/env node
// site-conformance-check.mjs — machine-checked baseline conformance for
// Ribose property sites (harmonization drive, riboseinc/www.ribose.com).
//
// Dependency-light by design: Node built-ins only. Run it against a built
// site directory (default `dist/`) or against a deployed base URL. Exit code
// is 0 when every check passes, 1 when any check fails, and 2 on usage or
// setup errors, so it can gate CI directly.
//
// Usage:
//   node scripts/site-conformance-check.mjs [--site-dir dist] [--origin URL]
//   node scripts/site-conformance-check.mjs --url https://www.example.org
//
// Options:
//   --site-dir <dir>   Built site directory (default: dist).
//   --url <base>       Deployed site base URL; fetch-based checks.
//   --origin <url>     Origin used to treat absolute links as internal when
//                      checking a directory. Auto-detected from
//                      ../astro.config.mjs when omitted.
//   --max-pages <n>    Remote crawl request cap (default: 200).
//   --timeout <ms>     Per-request timeout for --url mode (default: 10000).
//   --json             Emit a machine-readable report instead of text.
//   -h, --help         Show this help.
//
// Baseline enforced:
//   1. Required routes serve content: /, /privacy/, /terms/, /data/, /status/,
//      /benchmarks/, /case-studies/, /adoption/, 404 handling, sitemap,
//      robots, and the NewsML-G2 feed.
//   2. Home page carries the network chrome: Ribose attribution, copyright,
//      ribose.com link, GitHub link, theme toggle, mobile nav, content
//      license link.
//   3. The /data page and published registry index, bundle manifests and
//      tarballs are present, parse, and match their recorded checksums.
//   4. The benchmark hub, case studies, and adoption pages carry their
//      receipt-derived content (methodology/quiet-host labels, required peer
//      comparisons, no-receipt axes, copy-ready quickstarts, privacy policy,
//      downloadable receipt links) and JSON-LD structured data.
//   5. The sitemap lists the proof pages and each new page carries the
//      expected JSON-LD types (Dataset/FAQPage, CollectionPage/ItemList/
//      TechArticle).
//   6. Internal links resolve: every local href in the built HTML maps to a
//      file (directory mode) or returns a non-error response (URL mode).

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

const REQUIRED_ROUTES = [
  { id: "home", label: "/", routes: ["/"] },
  {
    id: "privacy",
    label: "/privacy/ (or /privacy)",
    routes: ["/privacy/", "/privacy"],
  },
  { id: "terms", label: "/terms/ (or /terms)", routes: ["/terms/", "/terms"] },
  {
    id: "not-found",
    label: "404 handling (/404.html)",
    routes: ["/404.html"],
    kind: "404",
  },
  {
    id: "sitemap",
    label: "/sitemap-index.xml (or /sitemap.xml)",
    routes: ["/sitemap-index.xml", "/sitemap.xml"],
  },
  { id: "robots", label: "/robots.txt", routes: ["/robots.txt"] },
  {
    id: "newsml",
    label: "/news-data/newsml.xml",
    routes: ["/news-data/newsml.xml"],
  },
  {
    id: "data",
    label: "/data/ (data distribution)",
    routes: ["/data/", "/data"],
  },
  {
    id: "status",
    label: "/status/ (status & receipts)",
    routes: ["/status/", "/status"],
  },
  {
    id: "benchmarks",
    label: "/benchmarks/ (benchmark comparison hub)",
    routes: ["/benchmarks/", "/benchmarks"],
  },
  {
    id: "case-studies",
    label: "/case-studies/ (case studies)",
    routes: ["/case-studies/", "/case-studies"],
  },
  {
    id: "adoption",
    label: "/adoption/ (adoption metrics)",
    routes: ["/adoption/", "/adoption"],
  },
];

const MAX_REPORTED_BROKEN = 25;
const GROUP_ROUTES = "Required routes";
const GROUP_ELEMENTS = "Home page elements";
const GROUP_LINKS = "Internal link integrity";
const GROUP_DATA = "Data distribution";
const GROUP_HUB = "Benchmark hub";
const GROUP_CASES = "Case studies";
const GROUP_ADOPTION = "Adoption metrics";
const GROUP_SEO = "Structured data & sitemap";
const SITEMAP_ROUTES = [
  "/",
  "/benchmarks/",
  "/case-studies/",
  "/adoption/",
  "/use-cases/",
  "/why-semalume/",
  "/status/",
];

const results = [];
const context = { mode: null, target: null, origin: null };

function add(group, status, label, detail = "", details = []) {
  results.push({ group, status, label, detail, details });
}
const pass = (group, label, detail = "") =>
  add(group, "pass", label, detail);
const fail = (group, label, detail = "", details = []) =>
  add(group, "fail", label, detail, details);
const skip = (group, label, detail = "") =>
  add(group, "skip", label, detail);

function printUsage() {
  console.log(`Usage:
  node scripts/site-conformance-check.mjs [--site-dir dist] [--origin URL]
  node scripts/site-conformance-check.mjs --url https://www.example.org

Options:
  --site-dir <dir>   Built site directory (default: dist)
  --url <base>       Deployed site base URL; fetch-based checks
  --origin <url>     Treat absolute links to this origin as internal in
                     directory mode (auto-detected from ../astro.config.mjs)
  --max-pages <n>    Remote crawl request cap (default: 200)
  --timeout <ms>     Per-request timeout in URL mode (default: 10000)
  --hub              Corporate hub mode (skip spoke-only attribution check)
  --json             Emit a machine-readable report
  -h, --help         Show this help`);
}

let opts;
try {
  opts = parseArgs({
    options: {
      "site-dir": { type: "string" },
      url: { type: "string" },
      origin: { type: "string" },
      timeout: { type: "string", default: "10000" },
      "max-pages": { type: "string", default: "200" },
      hub: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  }).values;
} catch (err) {
  console.error(`site-conformance-check: ${err.message}`);
  printUsage();
  process.exit(2);
}

if (opts.help) {
  printUsage();
  process.exit(0);
}
if (opts.url && opts["site-dir"]) {
  console.error(
    "site-conformance-check: use either --url or --site-dir, not both",
  );
  process.exit(2);
}
if (opts.url && opts.origin) {
  console.error(
    "site-conformance-check: --origin only applies to --site-dir mode",
  );
  process.exit(2);
}

const timeout = Number.parseInt(opts.timeout, 10);
if (!Number.isFinite(timeout) || timeout <= 0) {
  console.error(`site-conformance-check: invalid --timeout: ${opts.timeout}`);
  process.exit(2);
}
const maxPages = Number.parseInt(opts["max-pages"], 10);
if (!Number.isFinite(maxPages) || maxPages <= 0) {
  console.error(
    `site-conformance-check: invalid --max-pages: ${opts["max-pages"]}`,
  );
  process.exit(2);
}
const siteDir = opts["site-dir"] || "dist";

// ---------------------------------------------------------------------------
// HTML helpers (regex-based: no DOM dependency, good enough for conformance).
// ---------------------------------------------------------------------------

function decodeEntities(input) {
  return input.replace(
    /&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi,
    (match, entity) => {
      const lower = entity.toLowerCase();
      switch (lower) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        case "nbsp":
          return " ";
        case "copy":
          return "©";
        case "hellip":
          return "…";
        case "mdash":
          return "—";
        case "ndash":
          return "–";
        default:
          break;
      }
      try {
        if (lower.startsWith("#x")) {
          return String.fromCodePoint(Number.parseInt(lower.slice(2), 16));
        }
        if (lower.startsWith("#")) {
          return String.fromCodePoint(Number.parseInt(lower.slice(1), 10));
        }
      } catch {
        // Invalid code point: leave the entity untouched.
      }
      return match;
    },
  );
}

function stripTagBlock(html, tagName, replacement) {
  const openToken = `<${tagName}`;
  const closeToken = `</${tagName}`;
  let current = html;
  for (;;) {
    const lower = current.toLowerCase();
    let start = lower.indexOf(openToken);
    while (start !== -1) {
      const nextChar = lower[start + openToken.length];
      if (!nextChar || /[\s/>]/.test(nextChar)) break;
      start = lower.indexOf(openToken, start + openToken.length);
    }
    if (start === -1) break;
    const closeStart = lower.indexOf(closeToken, start + openToken.length);
    if (closeStart === -1) {
      current = current.slice(0, start) + replacement;
      break;
    }
    const closeEnd = current.indexOf(">", closeStart + closeToken.length);
    if (closeEnd === -1) {
      current = current.slice(0, start) + replacement;
      break;
    }
    current = current.slice(0, start) + replacement + current.slice(closeEnd + 1);
  }
  return current;
}

function stripComments(html, replacement) {
  let current = html;
  for (;;) {
    const start = current.indexOf("<!--");
    if (start === -1) break;
    const end = current.indexOf("-->", start + 4);
    if (end === -1) {
      current = current.slice(0, start) + replacement;
      break;
    }
    current = current.slice(0, start) + replacement + current.slice(end + 3);
  }
  return current;
}

function htmlToText(html) {
  let cleaned = stripTagBlock(html, "script", " ");
  cleaned = stripTagBlock(cleaned, "style", " ");
  cleaned = stripComments(cleaned, " ");
  let prev;
  do {
    prev = cleaned;
    cleaned = cleaned.replace(/<[^>]+>/g, " ");
  } while (cleaned !== prev);
  return decodeEntities(cleaned).replace(/\s+/g, " ").trim();
}

function stripNonMarkup(html) {
  let cleaned = stripTagBlock(html, "script", "");
  cleaned = stripTagBlock(cleaned, "style", "");
  cleaned = stripComments(cleaned, "");
  return cleaned;
}

function extractHrefs(html) {
  const hrefs = [];
  const pattern = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  for (const match of html.matchAll(pattern)) {
    const raw = match[1] ?? match[2] ?? match[3] ?? "";
    hrefs.push(decodeEntities(raw.trim()));
  }
  return hrefs;
}

function findAnchor(html, pattern) {
  const anchorPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(anchorPattern)) {
    const attrs = match[1];
    const hrefMatch = attrs.match(
      /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i,
    );
    const href = decodeEntities(
      hrefMatch
        ? (hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? "")
        : "",
    );
    const text = htmlToText(match[2]);
    if (pattern.test(href) || pattern.test(text)) {
      return { href, text };
    }
  }
  return null;
}

function findControl(html, pattern) {
  const tagPattern = /<(?:button|input|select|label|summary)\b[^>]*>/gi;
  for (const match of html.matchAll(tagPattern)) {
    if (pattern.test(match[0])) return match[0];
  }
  const rolePattern =
    /<[a-z][a-z0-9-]*\b[^>]*\brole=["'](?:button|switch)["'][^>]*>/gi;
  for (const match of html.matchAll(rolePattern)) {
    if (pattern.test(match[0])) return match[0];
  }
  return null;
}

function snippet(html, limit = 120) {
  const compact = html.replace(/\s+/g, " ").trim();
  return compact.length > limit ? `${compact.slice(0, limit)}…` : compact;
}

// ---------------------------------------------------------------------------
// Shared element checks (run against the home page HTML).
// ---------------------------------------------------------------------------

function checkHomeElements(html) {
  const footerMatch = html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/i);
  const footer = footerMatch ? footerMatch[1] : "";
  const footerText = htmlToText(footer);

  if (!footer) {
    fail(GROUP_ELEMENTS, "footer element", "no <footer> found on /");
  } else {
    pass(GROUP_ELEMENTS, "footer element", "<footer> found on /");
  }

  if (opts.hub) {
    skip(
      GROUP_ELEMENTS,
      'footer Ribose attribution ("An open source project of Ribose")',
      "corporate hub (--hub)",
    );
  } else if (/an open source project of ribose/i.test(footerText)) {
    pass(
      GROUP_ELEMENTS,
      'footer Ribose attribution ("An open source project of Ribose")',
    );
  } else {
    fail(
      GROUP_ELEMENTS,
      'footer Ribose attribution ("An open source project of Ribose")',
      footer
        ? `footer text: "${snippet(footerText, 160)}"`
        : "no <footer> to inspect",
    );
  }

  const hasCopyrightMark = /(?:©|&copy;|copyright)/i.test(footerText);
  const hasYear = /\b(?:19|20)\d{2}\b/.test(footerText);
  const hasRibose = /\bribose\b/i.test(footerText);
  if (hasCopyrightMark && hasYear && hasRibose) {
    pass(GROUP_ELEMENTS, "footer copyright line (© year Ribose)");
  } else {
    const missing = [
      !hasCopyrightMark ? "©/copyright" : null,
      !hasYear ? "year" : null,
      !hasRibose ? "Ribose" : null,
    ]
      .filter(Boolean)
      .join(", ");
    fail(
      GROUP_ELEMENTS,
      "footer copyright line (© year Ribose)",
      missing ? `missing: ${missing}` : "footer not found",
    );
  }

  const riboseLink = findAnchor(footer, /(?:^|\.)ribose\.com(?:\/|$)/i);
  if (riboseLink) {
    pass(GROUP_ELEMENTS, "footer link to ribose.com", riboseLink.href);
  } else {
    fail(
      GROUP_ELEMENTS,
      "footer link to ribose.com",
      footer ? "no anchor to ribose.com in footer" : "no <footer> to inspect",
    );
  }

  const githubLink = findAnchor(html, /github\.com\//i);
  if (githubLink) {
    pass(
      GROUP_ELEMENTS,
      "GitHub link (nav or footer)",
      githubLink.href || githubLink.text,
    );
  } else {
    fail(GROUP_ELEMENTS, "GitHub link (nav or footer)", "no github.com link");
  }

  const themeControl = findControl(
    html,
    /theme|dark[\s_-]?mode|light[\s_-]?dark|color[\s_-]?scheme/i,
  );
  if (themeControl) {
    pass(GROUP_ELEMENTS, "theme toggle control", snippet(themeControl));
  } else {
    fail(
      GROUP_ELEMENTS,
      "theme toggle control",
      "no button/control with a theme/dark label or id",
    );
  }

  const navControl = findControl(
    html,
    /menu|navigation|\bnav\b|hamburger|drawer/i,
  );
  if (navControl) {
    pass(GROUP_ELEMENTS, "mobile nav control", snippet(navControl));
  } else {
    fail(
      GROUP_ELEMENTS,
      "mobile nav control",
      "no button/control with a menu/nav label or id",
    );
  }

  const licenseLink = findAnchor(
    footer,
    /creativecommons\.org|\blicen[cs]e\b|licensing|cc[\s_-]?by/i,
  );
  if (licenseLink) {
    pass(
      GROUP_ELEMENTS,
      "footer content license link",
      licenseLink.href || licenseLink.text,
    );
  } else {
    fail(
      GROUP_ELEMENTS,
      "footer content license link",
      footer ? "no license anchor in footer" : "no <footer> to inspect",
    );
  }
}

// ---------------------------------------------------------------------------
// Filesystem (built directory) mode.
// ---------------------------------------------------------------------------

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function candidateFiles(routePath) {
  const decoded = safeDecode(
    (routePath || "/").split("?")[0].split("#")[0],
  );
  const relativePath = decoded.replace(/^\/+/, "");
  if (relativePath === "") return ["index.html"];
  if (decoded.endsWith("/")) return [`${relativePath}index.html`];
  return [relativePath, `${relativePath}.html`, `${relativePath}/index.html`];
}

function safeJoin(root, relativePath) {
  const full = resolve(root, relativePath);
  if (full !== root && !full.startsWith(root + sep)) return null;
  return full;
}

function findFsFile(root, routePath) {
  for (const candidate of candidateFiles(routePath)) {
    const full = safeJoin(root, candidate);
    if (full && existsSync(full) && statSync(full).isFile()) {
      return full;
    }
  }
  return null;
}

function relativeToRoot(root, file) {
  return relative(root, file).split(sep).join("/");
}

function fileToRoute(root, file) {
  const relativePath = relativeToRoot(root, file);
  if (relativePath === "index.html") return "/";
  if (relativePath.endsWith("/index.html")) {
    return `/${relativePath.slice(0, -"index.html".length)}`;
  }
  return `/${relativePath}`;
}

function walkHtmlFiles(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkHtmlFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".html")) {
      out.push(full);
    }
  }
}

function configuredOrigin(dir, explicit) {
  if (explicit) {
    try {
      return new URL(explicit).origin;
    } catch {
      console.error(
        `site-conformance-check: invalid --origin URL: ${explicit}`,
      );
      process.exit(2);
    }
  }
  const parent = resolve(dir, "..");
  for (const name of ["astro.config.mjs", "astro.config.ts", "astro.config.js"]) {
    try {
      const source = readFileSync(join(parent, name), "utf8");
      const match = source.match(
        /\bsite\s*:\s*["'`]([^"'`]+)["'`]/,
      );
      if (match) return new URL(match[1]).origin;
    } catch {
      // No readable Astro config next to the build directory.
    }
  }
  return null;
}

function localHrefTarget(rawHref, sourceRoute, origin) {
  const href = rawHref.trim();
  if (!href || href.startsWith("#")) return null;
  if (/^(?:mailto:|tel:|javascript:|data:|blob:|ftp:)/i.test(href)) {
    return null;
  }
  if (href.startsWith("//")) {
    let url;
    try {
      url = new URL(`https:${href}`);
    } catch {
      return null;
    }
    if (!origin || url.origin !== origin) return null;
    return { pathname: safeDecode(url.pathname) };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
    let url;
    try {
      url = new URL(href);
    } catch {
      return null;
    }
    if (!/^https?:$/.test(url.protocol)) return null;
    if (!origin || url.origin !== origin) return null;
    return { pathname: safeDecode(url.pathname) };
  }
  let url;
  try {
    url = new URL(href, `https://local.invalid${sourceRoute}`);
  } catch {
    return null;
  }
  return { pathname: safeDecode(url.pathname) };
}

function crawlFilesystem(root, origin) {
  const htmlFiles = [];
  walkHtmlFiles(root, htmlFiles);

  const broken = [];
  let checked = 0;
  for (const file of htmlFiles) {
    const sourceRoute = fileToRoute(root, file);
    const html = stripNonMarkup(readFileSync(file, "utf8"));
    for (const href of extractHrefs(html)) {
      const target = localHrefTarget(href, sourceRoute, origin);
      if (!target) continue;
      checked++;
      if (!findFsFile(root, target.pathname)) {
        broken.push({
          source: sourceRoute,
          href,
          target: target.pathname,
        });
      }
    }
  }
  return { pages: htmlFiles.length, checked, broken };
}

// ---------------------------------------------------------------------------
// Data distribution checks (/data/, registry index, bundle manifests/tarballs)
// ---------------------------------------------------------------------------

function canonicalJsonValue(value) {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonValue(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJsonValue(value[key])}`)
      .join(",")}}`;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "null";
  }
  return JSON.stringify(value);
}

function canonicalManifestChecksum(manifest) {
  const { checksum: _checksum, ...payload } = manifest;
  return `sha256:${createHash("sha256")
    .update(Buffer.from(canonicalJsonValue(payload), "utf8"))
    .digest("hex")}`;
}

function sha256FileTag(path) {
  return `sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
}

function urlPathname(raw) {
  try {
    return safeDecode(new URL(raw).pathname);
  } catch {
    return null;
  }
}

function checkDataPageContent(html) {
  const text = htmlToText(html);
  if (/semalume data/i.test(text)) {
    pass(GROUP_DATA, "data page documents the semalume data CLI", "found in page text");
  } else {
    fail(
      GROUP_DATA,
      "data page documents the semalume data CLI",
      "no \"semalume data\" text on /data/",
    );
  }
  if (/registry/i.test(text) && /bundle/i.test(text)) {
    pass(GROUP_DATA, "data page documents registry and bundles");
  } else {
    fail(
      GROUP_DATA,
      "data page documents registry and bundles",
      "missing registry/bundle wording on /data/",
    );
  }
  const hrefs = extractHrefs(html);
  if (hrefs.some((href) => /bundle\.schema\.json|collection\.schema\.json/.test(href))) {
    pass(GROUP_DATA, "data page links data distribution schemas");
  } else {
    fail(
      GROUP_DATA,
      "data page links data distribution schemas",
      "no bundle/collection schema link on /data/",
    );
  }
}

function checkBenchmarkHubContent(html) {
  const text = htmlToText(html);
  const hrefs = extractHrefs(html);
  if (/id="benchmark-provenance"/.test(html) && /quiet_host/.test(text) && /(quiet host|contended host|quiet-host unknown)/i.test(text)) {
    pass(GROUP_HUB, "benchmark hub publishes methodology and quiet-host labels");
  } else {
    fail(GROUP_HUB, "benchmark hub publishes methodology and quiet-host labels", "provenance section or quiet-host label missing");
  }
  const peers = ["Pygments", "Rouge", "tree-sitter", "Shiki", "Syntect"];
  const missingPeers = peers.filter((peer) => !text.includes(peer));
  if (missingPeers.length === 0) {
    pass(GROUP_HUB, "benchmark hub compares Pygments, Rouge, tree-sitter, Shiki and Syntect", "all peers present");
  } else {
    fail(GROUP_HUB, "benchmark hub compares Pygments, Rouge, tree-sitter, Shiki and Syntect", `missing: ${missingPeers.join(", ")}`);
  }
  const pending = ["WASM SIMD lexer", "Streaming workloads", "Agent workloads"];
  const missingPending = pending.filter((label) => !text.includes(label));
  if (missingPending.length === 0 && /no receipt/i.test(text)) {
    pass(GROUP_HUB, "benchmark hub marks no-receipt axes (WASM SIMD lexers, streaming, agent workloads)");
  } else {
    fail(GROUP_HUB, "benchmark hub marks no-receipt axes (WASM SIMD lexers, streaming, agent workloads)", `missing: ${missingPending.join(", ")}`);
  }
  const hasIndex = hrefs.some((href) => href === "/receipts/index.json");
  const receiptHrefs = hrefs.filter((href) => /^\/receipts\/(benchmark-competitive|benchmark-warm|benchmark-json|incremental-benchmark|load-budget)\.json$/.test(href));
  if (hasIndex && receiptHrefs.length >= 5) {
    pass(GROUP_HUB, "benchmark hub links downloadable receipts and the receipt index", `${receiptHrefs.length} receipt links`);
  } else {
    fail(GROUP_HUB, "benchmark hub links downloadable receipts and the receipt index", `index=${hasIndex}, links=${receiptHrefs.length}`);
  }
  const types = ["Dataset", "FAQPage", "WebPage"];
  const missingTypes = types.filter((type) => !new RegExp(`"@type"\\s*:\\s*"${type}"`).test(html));
  if (missingTypes.length === 0) {
    pass(GROUP_HUB, "benchmark hub embeds Dataset + FAQPage JSON-LD", types.join(", "));
  } else {
    fail(GROUP_HUB, "benchmark hub embeds Dataset + FAQPage JSON-LD", `missing: ${missingTypes.join(", ")}`);
  }
  if (/id="benchmark-pending"/.test(html) && /id="benchmark-downloads"/.test(html) && /id="benchmark-faq"/.test(html)) {
    pass(GROUP_HUB, "benchmark hub has pending, FAQ and downloads sections");
  } else {
    fail(GROUP_HUB, "benchmark hub has pending, FAQ and downloads sections", "section ids missing");
  }
}

function checkCaseStudiesContent(html) {
  const text = htmlToText(html);
  const hrefs = extractHrefs(html);
  const storyCount = (html.match(/class="case-study\b/g) || []).length;
  if (storyCount >= 2) {
    pass(GROUP_CASES, "case studies page renders at least two stories", `${storyCount} stories`);
  } else {
    fail(GROUP_CASES, "case studies page renders at least two stories", `${storyCount} stories`);
  }
  const codeBlocks = (html.match(/<div\b[^>]*\bdata-codeblock\b[^>]*>/g) || []).length;
  const copyButtons = (html.match(/<button\b[^>]*\bdata-copy-code\b[^>]*>/g) || []).length;
  const hasQuickstart = /semalume-rs mcp/.test(text) && /BundleLoader\.fromUrl/.test(text) && /semalume data lock/.test(text);
  if (codeBlocks >= 4 && copyButtons === codeBlocks && hasQuickstart) {
    pass(GROUP_CASES, "case studies quickstarts are copy-ready code blocks", `${codeBlocks} blocks, ${copyButtons} copy buttons`);
  } else {
    fail(GROUP_CASES, "case studies quickstarts are copy-ready code blocks", `blocks=${codeBlocks}, buttons=${copyButtons}, quickstart=${hasQuickstart}`);
  }
  const hasRepoLinks = hrefs.some((href) => /^https:\/\/github\.com\/semalume\//.test(href));
  const hasDocsLink = hrefs.some((href) => href === "/docs/" || href.startsWith("/docs/#"));
  if (hasRepoLinks && hasDocsLink) {
    pass(GROUP_CASES, "case studies link docs and semalume repositories");
  } else {
    fail(GROUP_CASES, "case studies link docs and semalume repositories", `repo=${hasRepoLinks}, docs=${hasDocsLink}`);
  }
  const types = ["CollectionPage", "ItemList", "TechArticle"];
  const missingTypes = types.filter((type) => !new RegExp(`"@type"\\s*:\\s*"${type}"`).test(html));
  if (missingTypes.length === 0) {
    pass(GROUP_CASES, "case studies embeds CollectionPage + ItemList + TechArticle JSON-LD", types.join(", "));
  } else {
    fail(GROUP_CASES, "case studies embeds CollectionPage + ItemList + TechArticle JSON-LD", `missing: ${missingTypes.join(", ")}`);
  }
}

function checkAdoptionContent(html) {
  const text = htmlToText(html);
  const hrefs = extractHrefs(html);
  if (/id="adoption-panel"/.test(html) && /id="adoption-methodology"/.test(html)) {
    pass(GROUP_ADOPTION, "adoption page renders panel and methodology sections");
  } else {
    fail(GROUP_ADOPTION, "adoption page renders panel and methodology sections", "panel or methodology id missing");
  }
  const registries = ["npm", "PyPI", "RubyGems", "crates.io"];
  const missing = registries.filter((name) => !text.includes(name));
  if (missing.length === 0) {
    pass(GROUP_ADOPTION, "adoption panel lists every package registry", registries.join(", "));
  } else {
    fail(GROUP_ADOPTION, "adoption panel lists every package registry", `missing: ${missing.join(", ")}`);
  }
  if (/no analytics scripts/i.test(text) && /no cookies/i.test(text) && /no IP/i.test(text)) {
    pass(GROUP_ADOPTION, "adoption page states the privacy-friendly measurement policy");
  } else {
    fail(GROUP_ADOPTION, "adoption page states the privacy-friendly measurement policy", "privacy statement missing");
  }
  if (hrefs.some((href) => href === "/receipts/adoption-metrics.json") && hrefs.some((href) => href === "/privacy/")) {
    pass(GROUP_ADOPTION, "adoption page links the snapshot receipt and privacy policy");
  } else {
    fail(GROUP_ADOPTION, "adoption page links the snapshot receipt and privacy policy");
  }
  const types = ["WebPage", "Dataset"];
  const missingTypes = types.filter((type) => !new RegExp(`"@type"\\s*:\\s*"${type}"`).test(html));
  if (missingTypes.length === 0) {
    pass(GROUP_ADOPTION, "adoption page embeds Dataset JSON-LD", types.join(", "));
  } else {
    fail(GROUP_ADOPTION, "adoption page embeds Dataset JSON-LD", `missing: ${missingTypes.join(", ")}`);
  }
}

function parseSitemapLocs(xml) {
  const locs = [];
  for (const match of String(xml).matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) {
    locs.push(decodeEntities(match[1]));
  }
  return locs;
}

function checkSitemapFilesystem(root) {
  const indexFile = ["sitemap-index.xml", "sitemap.xml"]
    .map((name) => join(root, name))
    .find((path) => existsSync(path));
  if (!indexFile) {
    fail(GROUP_SEO, "sitemap lists benchmark hub, case studies and adoption routes", "no sitemap-index.xml or sitemap.xml");
    return;
  }
  const pending = [indexFile];
  const seen = new Set();
  const urls = [];
  while (pending.length > 0) {
    const file = pending.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    let locs = [];
    try {
      locs = parseSitemapLocs(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    for (const loc of locs) {
      let pathname = null;
      try {
        pathname = new URL(loc).pathname;
      } catch {
        continue;
      }
      if (/sitemap[^/]*\.xml$/i.test(pathname)) {
        const child = join(root, safeDecode(pathname).replace(/^\/+/, ""));
        if (existsSync(child)) pending.push(child);
      } else {
        urls.push(pathname);
      }
    }
  }
  const missing = SITEMAP_ROUTES.filter((route) => !urls.includes(route));
  if (missing.length === 0) {
    pass(GROUP_SEO, "sitemap lists benchmark hub, case studies and adoption routes", `${urls.length} URLs`);
  } else {
    fail(GROUP_SEO, "sitemap lists benchmark hub, case studies and adoption routes", `missing: ${missing.join(", ")}`);
  }
  const types = ["Dataset", "FAQPage", "ItemList", "TechArticle"];
  const missingTypes = [];
  for (const rel of ["benchmarks/index.html", "case-studies/index.html", "adoption/index.html"]) {
    const file = join(root, rel);
    if (!existsSync(file)) {
      missingTypes.push(`${rel} missing`);
      continue;
    }
    const html = readFileSync(file, "utf8");
    const expected = rel === "benchmarks/index.html" ? ["Dataset", "FAQPage"] : rel === "case-studies/index.html" ? ["CollectionPage", "ItemList", "TechArticle"] : ["Dataset"];
    for (const type of expected) {
      if (!new RegExp(`"@type"\\s*:\\s*"${type}"`).test(html)) missingTypes.push(`${rel}: ${type}`);
    }
  }
  if (missingTypes.length === 0) {
    pass(GROUP_SEO, "new pages carry JSON-LD structured data across pages", types.join(", "));
  } else {
    fail(GROUP_SEO, "new pages carry JSON-LD structured data across pages", `missing: ${missingTypes.join(", ")}`);
  }
}

function checkDataAssetsFilesystem(root) {
  const indexPath = findFsFile(root, "/data/index.json");
  if (!indexPath) {
    fail(
      GROUP_DATA,
      "/data/index.json (published registry index)",
      "missing dist/data/index.json (run npm run build:data)",
    );
    return;
  }
  let index;
  try {
    index = JSON.parse(readFileSync(indexPath, "utf8"));
  } catch (err) {
    fail(GROUP_DATA, "/data/index.json (published registry index)", `invalid JSON: ${err.message}`);
    return;
  }
  if (index.kind !== "semalume.registry") {
    fail(
      GROUP_DATA,
      "/data/index.json (published registry index)",
      `expected kind semalume.registry, got ${JSON.stringify(index.kind)}`,
    );
    return;
  }
  const bundles = Array.isArray(index.bundles) ? index.bundles : [];
  if (bundles.length === 0) {
    fail(GROUP_DATA, "/data/index.json bundles", "no bundles in registry index");
    return;
  }
  pass(GROUP_DATA, "/data/index.json (published registry index)", `${bundles.length} bundle(s)`);

  for (const bundle of bundles) {
    const version = bundle.bundle_version;
    const manifestPathname = urlPathname(bundle.manifest_url);
    const manifestFile = manifestPathname
      ? findFsFile(root, manifestPathname)
      : null;
    if (!manifestFile) {
      fail(
        GROUP_DATA,
        `bundle ${version} manifest`,
        `missing file for ${bundle.manifest_url}`,
      );
    } else {
      try {
        const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
        if (manifest.kind !== "semalume.bundle") {
          fail(GROUP_DATA, `bundle ${version} manifest`, `unexpected kind ${JSON.stringify(manifest.kind)}`);
        } else if (manifest.checksum !== bundle.checksum) {
          fail(
            GROUP_DATA,
            `bundle ${version} manifest`,
            `manifest checksum ${manifest.checksum} != registry ${bundle.checksum}`,
          );
        } else if (canonicalManifestChecksum(manifest) !== manifest.checksum) {
          fail(GROUP_DATA, `bundle ${version} manifest`, "canonical checksum mismatch");
        } else {
          pass(GROUP_DATA, `bundle ${version} manifest`, relativeToRoot(root, manifestFile));
        }
      } catch (err) {
        fail(GROUP_DATA, `bundle ${version} manifest`, `invalid JSON: ${err.message}`);
      }
    }

    const tarballPathname = urlPathname(bundle.tarball_url);
    const tarballFile = tarballPathname
      ? findFsFile(root, tarballPathname)
      : null;
    if (!tarballFile) {
      fail(
        GROUP_DATA,
        `bundle ${version} tarball`,
        `missing file for ${bundle.tarball_url}`,
      );
    } else {
      const digest = sha256FileTag(tarballFile);
      if (digest !== bundle.tarball_sha256) {
        fail(
          GROUP_DATA,
          `bundle ${version} tarball`,
          `sha256 ${digest} != registry ${bundle.tarball_sha256}`,
        );
      } else {
        pass(
          GROUP_DATA,
          `bundle ${version} tarball`,
          `${relativeToRoot(root, tarballFile)} (${digest})`,
        );
      }
    }
  }
}

function checkFilesystem() {
  const root = resolve(siteDir);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    console.error(
      `site-conformance-check: site directory not found: ${siteDir}\n` +
        "Build the site first (npm run build).",
    );
    process.exit(2);
  }
  const origin = configuredOrigin(root, opts.origin);
  context.mode = "filesystem";
  context.target = root;
  context.origin = origin;

  if (!opts.json) {
    console.log(`target: ${root} (filesystem)`);
    console.log(
      `origin: ${origin || "unknown (absolute internal links are not checked)"}`,
    );
  }

  let homeHtml = null;
  let dataHtml = null;
  let benchmarksHtml = null;
  let caseStudiesHtml = null;
  let adoptionHtml = null;
  for (const spec of REQUIRED_ROUTES) {
    if (spec.kind === "404") {
      const file = findFsFile(root, "/404.html");
      if (file && statSync(file).size > 0) {
        pass(GROUP_ROUTES, spec.label, relativeToRoot(root, file));
      } else {
        fail(
          GROUP_ROUTES,
          spec.label,
          "no non-empty dist/404.html (Astro: src/pages/404.astro)",
        );
      }
      continue;
    }

    let found = null;
    for (const route of spec.routes) {
      const file = findFsFile(root, route);
      if (file && statSync(file).size > 0) {
        found = { route, file };
        break;
      }
    }
    if (found) {
      const via =
        found.route !== spec.routes[0] ? ` (via ${found.route})` : "";
      pass(
        GROUP_ROUTES,
        spec.label,
        `${relativeToRoot(root, found.file)}${via}`,
      );
      if (spec.id === "home") {
        homeHtml = readFileSync(found.file, "utf8");
      }
      if (spec.id === "data") {
        dataHtml = readFileSync(found.file, "utf8");
      }
      if (spec.id === "benchmarks") {
        benchmarksHtml = readFileSync(found.file, "utf8");
      }
      if (spec.id === "case-studies") {
        caseStudiesHtml = readFileSync(found.file, "utf8");
      }
      if (spec.id === "adoption") {
        adoptionHtml = readFileSync(found.file, "utf8");
      }
    } else {
      fail(
        GROUP_ROUTES,
        spec.label,
        `no non-empty file for ${spec.routes.join(" or ")}`,
      );
    }
  }

  if (homeHtml) {
    checkHomeElements(homeHtml);
  } else {
    skip(
      GROUP_ELEMENTS,
      "all home page element checks",
      "home page missing or empty",
    );
  }

  if (dataHtml) {
    checkDataPageContent(dataHtml);
  } else {
    skip(GROUP_DATA, "data page content checks", "data page missing or empty");
  }
  checkDataAssetsFilesystem(root);
  if (benchmarksHtml) {
    checkBenchmarkHubContent(benchmarksHtml);
  } else {
    skip(GROUP_HUB, "benchmark hub content checks", "benchmark hub page missing or empty");
  }
  if (caseStudiesHtml) {
    checkCaseStudiesContent(caseStudiesHtml);
  } else {
    skip(GROUP_CASES, "case studies content checks", "case studies page missing or empty");
  }
  if (adoptionHtml) {
    checkAdoptionContent(adoptionHtml);
  } else {
    skip(GROUP_ADOPTION, "adoption page content checks", "adoption page missing or empty");
  }
  checkSitemapFilesystem(root);

  if (homeHtml) {
    const crawl = crawlFilesystem(root, origin);
    const details = crawl.broken
      .slice(0, MAX_REPORTED_BROKEN)
      .map(
        (broken) =>
          `${broken.source} -> ${broken.href} (no file for ${broken.target})`,
      );
    if (crawl.broken.length > MAX_REPORTED_BROKEN) {
      details.push(
        `… and ${crawl.broken.length - MAX_REPORTED_BROKEN} more`,
      );
    }
    if (crawl.broken.length === 0) {
      pass(
        GROUP_LINKS,
        `${crawl.checked} local hrefs checked across ${crawl.pages} HTML pages`,
        "0 broken",
      );
    } else {
      fail(
        GROUP_LINKS,
        `${crawl.checked} local hrefs checked across ${crawl.pages} HTML pages`,
        `${crawl.broken.length} broken`,
        details,
      );
    }
  } else {
    skip(
      GROUP_LINKS,
      "internal link integrity",
      "home page missing; crawl skipped",
    );
  }
}

async function checkSitemapRemote(base) {
  const pending = [new URL("/sitemap-index.xml", base), new URL("/sitemap.xml", base)];
  const seen = new Set();
  const urls = [];
  let indexFound = false;
  while (pending.length > 0 && seen.size < 20) {
    const url = pending.pop();
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    let xml = null;
    try {
      const response = await fetchWithTimeout(url, timeout);
      if (!response.ok) {
        await discardBody(response);
        continue;
      }
      if (!indexFound) indexFound = true;
      xml = await response.text();
    } catch {
      continue;
    }
    for (const loc of parseSitemapLocs(xml)) {
      let target;
      try {
        target = new URL(loc);
      } catch {
        continue;
      }
      if (/sitemap[^/]*\.xml$/i.test(target.pathname)) pending.push(target);
      else urls.push(target.pathname);
    }
  }
  if (!indexFound) {
    fail(GROUP_SEO, "sitemap lists benchmark hub, case studies and adoption routes", "sitemap fetch failed");
    return;
  }
  const missing = SITEMAP_ROUTES.filter((route) => !urls.includes(route));
  if (missing.length === 0) {
    pass(GROUP_SEO, "sitemap lists benchmark hub, case studies and adoption routes", `${urls.length} URLs`);
  } else {
    fail(GROUP_SEO, "sitemap lists benchmark hub, case studies and adoption routes", `missing: ${missing.join(", ")}`);
  }
}

// ---------------------------------------------------------------------------
// Remote (deployed URL) mode.
// ---------------------------------------------------------------------------

function joinBase(base, route) {
  const url = new URL(base.href);
  const prefix = url.pathname.replace(/\/+$/, "");
  url.pathname = `${prefix}${route.startsWith("/") ? route : `/${route}`}`;
  url.search = "";
  url.hash = "";
  return url;
}

async function fetchWithTimeout(url, timeoutMs, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      redirect: "follow",
      ...init,
      signal: controller.signal,
      headers: { "user-agent": "ribose-site-conformance/1.0", ...(init.headers || {}) },
    });
  } finally {
    clearTimeout(timer);
  }
}

function describeFetchError(err) {
  if (err && err.name === "AbortError") return "timeout";
  return (err && err.message) || String(err);
}

async function discardBody(response) {
  try {
    await response.body?.cancel();
  } catch {
    // Response already consumed or closed.
  }
}

async function probeRoutes(base, routes) {
  const failures = [];
  for (const route of routes) {
    const url = joinBase(base, route);
    try {
      const response = await fetchWithTimeout(url, timeout);
      const body = await response.text();
      if (response.ok && body.trim().length > 0) {
        return {
          ok: true,
          route,
          bytes: body.length,
          body,
        };
      }
      failures.push(
        `${route} -> ${response.status}${body.trim() ? "" : " (empty)"}`,
      );
    } catch (err) {
      failures.push(`${route} -> ${describeFetchError(err)}`);
    }
  }
  return { ok: false, detail: failures.join("; ") };
}

async function probe404(base) {
  try {
    const response = await fetchWithTimeout(joinBase(base, "/404.html"), timeout);
    const body = await response.text();
    if (response.ok && body.trim().length > 0) {
      return { ok: true, detail: "/404.html served (200)" };
    }
  } catch {
    // Fall through to the unknown-path probe.
  }
  const missingPath = `/_conformance_missing_${Date.now()}`;
  try {
    const response = await fetchWithTimeout(
      joinBase(base, missingPath),
      timeout,
    );
    await discardBody(response);
    if (response.status === 404) {
      return { ok: true, detail: "unknown path returns 404" };
    }
    return {
      ok: false,
      detail: `unknown path returned ${response.status}, expected 404`,
    };
  } catch (err) {
    return {
      ok: false,
      detail: `unknown path probe failed: ${describeFetchError(err)}`,
    };
  }
}

async function crawlRemote(base, homeUrl) {
  const queue = [{ url: homeUrl.href, source: "/" }];
  const seen = new Set();
  const broken = [];
  let requests = 0;
  let pages = 0;

  while (queue.length > 0 && requests < maxPages) {
    const current = queue.shift();
    if (seen.has(current.url)) continue;
    seen.add(current.url);
    requests++;

    let response;
    try {
      response = await fetchWithTimeout(current.url, timeout);
    } catch (err) {
      broken.push({
        source: current.source,
        href: current.url,
        detail: describeFetchError(err),
      });
      continue;
    }

    if (!response.ok) {
      broken.push({
        source: current.source,
        href: current.url,
        detail: `HTTP ${response.status}`,
      });
      await discardBody(response);
      continue;
    }

    const contentType = response.headers.get("content-type") || "";
    if (!/text\/html/i.test(contentType)) {
      await discardBody(response);
      continue;
    }

    pages++;
    const html = stripNonMarkup(await response.text());
    for (const href of extractHrefs(html)) {
      if (!href || href.startsWith("#")) continue;
      let target;
      try {
        target = new URL(href, current.url);
      } catch {
        continue;
      }
      if (!/^https?:$/.test(target.protocol)) continue;
      if (target.origin !== base.origin) continue;
      if (target.pathname.startsWith("/cdn-cgi/")) continue;
      target.search = "";
      target.hash = "";
      if (seen.has(target.href)) continue;
      queue.push({ url: target.href, source: current.url });
    }
  }

  return {
    requests,
    pages,
    broken,
    truncated: queue.length > 0,
  };
}

async function checkDataAssetsRemote(base) {
  let index;
  try {
    const response = await fetchWithTimeout(
      joinBase(base, "/data/index.json"),
      timeout,
    );
    if (!response.ok) {
      await discardBody(response);
      fail(
        GROUP_DATA,
        "/data/index.json (published registry index)",
        `HTTP ${response.status}`,
      );
      return;
    }
    index = JSON.parse(await response.text());
  } catch (err) {
    fail(
      GROUP_DATA,
      "/data/index.json (published registry index)",
      describeFetchError(err),
    );
    return;
  }
  if (index.kind !== "semalume.registry") {
    fail(
      GROUP_DATA,
      "/data/index.json (published registry index)",
      `expected kind semalume.registry, got ${JSON.stringify(index.kind)}`,
    );
    return;
  }
  const bundles = Array.isArray(index.bundles) ? index.bundles : [];
  if (bundles.length === 0) {
    fail(GROUP_DATA, "/data/index.json bundles", "no bundles in registry index");
    return;
  }
  pass(GROUP_DATA, "/data/index.json (published registry index)", `${bundles.length} bundle(s)`);

  for (const bundle of bundles) {
    const version = bundle.bundle_version;
    try {
      const response = await fetchWithTimeout(bundle.manifest_url, timeout);
      if (!response.ok) {
        await discardBody(response);
        fail(GROUP_DATA, `bundle ${version} manifest`, `HTTP ${response.status}`);
      } else {
        const manifest = JSON.parse(await response.text());
        if (manifest.kind !== "semalume.bundle") {
          fail(GROUP_DATA, `bundle ${version} manifest`, `unexpected kind ${JSON.stringify(manifest.kind)}`);
        } else if (manifest.checksum !== bundle.checksum) {
          fail(
            GROUP_DATA,
            `bundle ${version} manifest`,
            `manifest checksum ${manifest.checksum} != registry ${bundle.checksum}`,
          );
        } else if (canonicalManifestChecksum(manifest) !== manifest.checksum) {
          fail(GROUP_DATA, `bundle ${version} manifest`, "canonical checksum mismatch");
        } else {
          pass(GROUP_DATA, `bundle ${version} manifest`, bundle.manifest_url);
        }
      }
    } catch (err) {
      fail(GROUP_DATA, `bundle ${version} manifest`, describeFetchError(err));
    }
    try {
      const response = await fetchWithTimeout(bundle.tarball_url, timeout, {
        method: "HEAD",
      });
      await discardBody(response);
      if (response.ok) {
        pass(GROUP_DATA, `bundle ${version} tarball`, bundle.tarball_url);
      } else {
        fail(GROUP_DATA, `bundle ${version} tarball`, `HTTP ${response.status}`);
      }
    } catch (err) {
      fail(GROUP_DATA, `bundle ${version} tarball`, describeFetchError(err));
    }
  }
}

async function checkRemote() {
  let base;
  try {
    base = new URL(opts.url.endsWith("/") ? opts.url : `${opts.url}/`);
  } catch {
    console.error(
      `site-conformance-check: invalid --url base: ${opts.url}`,
    );
    process.exit(2);
  }
  if (!/^https?:$/.test(base.protocol)) {
    console.error(
      `site-conformance-check: --url must be http(s), got ${base.protocol}`,
    );
    process.exit(2);
  }

  context.mode = "remote";
  context.target = base.href;
  context.origin = base.origin;

  if (!opts.json) {
    console.log(`target: ${base.href} (remote)`);
  }

  let homeHtml = null;
  let dataHtml = null;
  let benchmarksHtml = null;
  let caseStudiesHtml = null;
  let adoptionHtml = null;
  for (const spec of REQUIRED_ROUTES) {
    if (spec.kind === "404") {
      const outcome = await probe404(base);
      if (outcome.ok) {
        pass(GROUP_ROUTES, spec.label, outcome.detail);
      } else {
        fail(GROUP_ROUTES, spec.label, outcome.detail);
      }
      continue;
    }

    const outcome = await probeRoutes(base, spec.routes);
    if (outcome.ok) {
      pass(
        GROUP_ROUTES,
        spec.label,
        `${outcome.route} (200, ${outcome.bytes} bytes)`,
      );
      if (spec.id === "home") homeHtml = outcome.body;
      if (spec.id === "data") dataHtml = outcome.body;
      if (spec.id === "benchmarks") benchmarksHtml = outcome.body;
      if (spec.id === "case-studies") caseStudiesHtml = outcome.body;
      if (spec.id === "adoption") adoptionHtml = outcome.body;
    } else {
      fail(GROUP_ROUTES, spec.label, outcome.detail);
    }
  }

  if (homeHtml) {
    checkHomeElements(homeHtml);
    const crawl = await crawlRemote(base, joinBase(base, "/"));
    const details = crawl.broken
      .slice(0, MAX_REPORTED_BROKEN)
      .map(
        (broken) =>
          `${broken.source} -> ${broken.href} (${broken.detail})`,
      );
    if (crawl.broken.length > MAX_REPORTED_BROKEN) {
      details.push(
        `… and ${crawl.broken.length - MAX_REPORTED_BROKEN} more`,
      );
    }
    if (crawl.broken.length === 0) {
      pass(
        GROUP_LINKS,
        `${crawl.requests} internal URLs checked across ${crawl.pages} HTML pages`,
        crawl.truncated
          ? `0 broken (crawl capped at --max-pages ${maxPages})`
          : "0 broken",
      );
    } else {
      fail(
        GROUP_LINKS,
        `${crawl.requests} internal URLs checked across ${crawl.pages} HTML pages`,
        `${crawl.broken.length} broken${crawl.truncated ? ` (crawl capped at --max-pages ${maxPages})` : ""}`,
        details,
      );
    }
  } else {
    skip(
      GROUP_ELEMENTS,
      "all home page element checks",
      "home page missing or empty",
    );
    skip(
      GROUP_LINKS,
      "internal link integrity",
      "home page missing; crawl skipped",
    );
  }

  if (dataHtml) {
    checkDataPageContent(dataHtml);
  } else {
    skip(GROUP_DATA, "data page content checks", "data page missing or empty");
  }
  await checkDataAssetsRemote(base);
  if (benchmarksHtml) {
    checkBenchmarkHubContent(benchmarksHtml);
  } else {
    skip(GROUP_HUB, "benchmark hub content checks", "benchmark hub page missing or empty");
  }
  if (caseStudiesHtml) {
    checkCaseStudiesContent(caseStudiesHtml);
  } else {
    skip(GROUP_CASES, "case studies content checks", "case studies page missing or empty");
  }
  if (adoptionHtml) {
    checkAdoptionContent(adoptionHtml);
  } else {
    skip(GROUP_ADOPTION, "adoption content checks", "adoption page missing or empty");
  }
  await checkSitemapRemote(base);
}

// ---------------------------------------------------------------------------
// Report and entry point.
// ---------------------------------------------------------------------------

function report() {
  const passed = results.filter((r) => r.status === "pass").length;
  const failed = results.filter((r) => r.status === "fail").length;
  const skipped = results.filter((r) => r.status === "skip").length;
  const summary = { passed, failed, skipped };

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          target: context.target,
          mode: context.mode,
          origin: context.origin,
          results,
          summary,
        },
        null,
        2,
      ),
    );
  } else {
    let currentGroup = null;
    for (const result of results) {
      if (result.group !== currentGroup) {
        console.log(`\n${result.group}`);
        currentGroup = result.group;
      }
      const detail = result.detail ? `  ${result.detail}` : "";
      console.log(
        `  ${result.status.toUpperCase().padEnd(4)}  ${result.label}${detail}`,
      );
      for (const line of result.details) {
        console.log(`        ${line}`);
      }
    }
    console.log(
      `\nSummary: ${passed} passed, ${failed} failed, ${skipped} skipped`,
    );
    console.log(
      failed === 0
        ? "Conformance check PASSED"
        : "Conformance check FAILED",
    );
  }

  process.exit(failed > 0 ? 1 : 0);
}

if (!opts.json) {
  console.log("Ribose property-site conformance check\n");
}

if (opts.url) {
  await checkRemote();
} else {
  checkFilesystem();
}

report();
