#!/usr/bin/env node
// DEPRECATED / UNWIRED (see issue #55): this was the pre-registry pipeline that
// produced the legacy static bundle under public/playground/languages and
// public/playground/themes. It is not referenced by package.json, CI, or the
// site; the registry-driven playground reads public/playground/register.json +
// public/data instead. The legacy output assets are intentionally retained (not
// deleted) pending explicit owner approval; do not wire this script back in.
//
// Original description: Builds the static data bundle consumed by /playground
// from the local grammars and themes mirrors: curated language artifacts (+
// embedded dependency closure), theme artifacts, a theme index with swatches,
// and the vocabulary artifact. Output is written only under public/playground/
// (the site's own directory).

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const siteRoot = resolve(here, '..')
const workspace = resolve(siteRoot, '..')
const grammarsRoot = join(workspace, 'grammars')
const themesRoot = join(workspace, 'themes')
const outRoot = join(siteRoot, 'public', 'playground')
const buildRoot = join(workspace, 'build', 'artifacts')

// Curated showcase languages, in display order.
const LANGUAGE_IDS = [
  'json', 'yaml', 'toml', 'xml', 'html', 'css', 'pdf', 'asn1',
  'javascript', 'typescript', 'jsx', 'python', 'rust', 'go',
  'c', 'cpp', 'java', 'kotlin', 'swift', 'csharp',
  'shell', 'sql', 'markdown', 'diff', 'ini', 'hcl',
  'lua', 'crystal', 'janet', 'sed', 'tcl',
]

const SAMPLE_OVERRIDES = {
  json: `{
  "name": "semalume",
  "version": "1.0.0",
  "keywords": ["semantic", "tokens", "themes"],
  "engine": { "runtime": "wasm", "incremental": true, "latency_ms": 4.2 },
  "notes": "Every byte belongs to a token."
}`,
  yaml: `# Semalume theme sample
name: github
variant: light
selectors:
  keyword: "#0550ae"
  string: "#0a3069"
  comment: "#6e7781"
enabled: true
count: 25
`,
  toml: `# Configuration for a Semalume language
title = "Semalume"
version = "1.0.0"

[engine]
runtime = "wasm"
incremental = true
workers = 4

[paths]
grammars = "../grammars/languages"
themes = "../themes"
`,
  xml: `<?xml version="1.0" encoding="UTF-8"?>
<catalog xmlns="https://semalume.org/ns/catalog">
  <language id="json" status="ported">
    <title>JSON</title>
    <aliases><alias>json</alias></aliases>
  </language>
  <language id="rust" status="ported">
    <title>Rust</title>
  </language>
</catalog>
`,
  html: `<div class="card" data-theme="github">
  <h1>Semalume</h1>
  <p>Semantic tokens, rendered through a theme.</p>
  <style>
    .card { color: #24292f; background: #f6f8fa; }
  </style>
  <script>
    const tokens = runtime.tokenize(document.body.innerText);
    console.info(tokens.length, "tokens");
  </script>
</div>
`,
  css: `:root {
  --bg: #f6f8fa;
  --fg: #24292f;
}

.card {
  color: var(--fg);
  background: var(--bg);
  padding: 1.25rem 1.5rem;
  border-radius: 0.75rem;
}

.card > h1:hover {
  color: #0550ae;
  text-decoration: underline;
}
`,
  javascript: `// Project the same token stream through any theme
import { Runtime } from "semalume-ts";

const runtime = new Runtime(grammarJson, classificationJson);

export function highlight(source, { theme, vocabulary }) {
  const stream = runtime.tokenize(source);
  const css = Runtime.renderCss(theme, vocabulary);
  return { html: runtime.renderHtml(source, theme), css, tokens: stream.tokens.length };
}

const result = highlight("const ready = true;", { theme, vocabulary });
console.log(\`\${result.tokens} tokens highlighted\`);
`,
  typescript: `interface Token {
  offset: number;
  length: number;
  role: string;
  modifiers: string[];
}

type Theme = { id: string; name: string };

export function summarize(tokens: Token[], theme: Theme): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const token of tokens) {
    counts[token.role] = (counts[token.role] ?? 0) + 1;
  }
  console.info("theme", theme.name);
  return counts;
}
`,
  python: `#!/usr/bin/env python3
"""Summarize a Semalume token stream by semantic role."""

from collections import Counter
from dataclasses import dataclass

@dataclass
class Token:
    offset: int
    length: int
    role: str
    modifiers: list[str]

def summarize(tokens: list[Token]) -> Counter:
    """Count tokens per role."""
    counts = Counter(token.role for token in tokens)
    for role, total in counts.most_common(3):
        print(f"{role}: {total}")
    return counts

if __name__ == "__main__":
    tokens = [Token(0, 5, "keyword", [])]
    summarize(tokens)
`,
  rust: `use std::collections::HashMap;

/// Count tokens by semantic role.
#[derive(Debug, Clone)]
pub struct Token {
    pub offset: usize,
    pub length: usize,
    pub role: String,
}

pub fn summarize(tokens: &[Token]) -> HashMap<&str, usize> {
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for token in tokens {
        *counts.entry(token.role.as_str()).or_insert(0) += 1;
    }
    counts
}

fn main() {
    let example = Token { offset: 0, length: 5, role: "keyword".to_string() };
    println!("{example:?}");
}
`,
  go: `package main

import (
	"fmt"
	"strings"
)

type Token struct {
	Offset int
	Length int
	Role   string
}

func summarize(tokens []Token) map[string]int {
	counts := make(map[string]int)
	for _, token := range tokens {
		counts[token.Role]++
	}
	return counts
}

func main() {
	tokens := []Token{{0, 5, "keyword"}, {6, 4, "string"}}
	fmt.Println(strings.Join([]string{"roles", fmt.Sprint(len(summarize(tokens)))}, ": "))
}
`,
  sql: `-- Roles in a query
SELECT u.id,
       u.name,
       COUNT(o.id) AS orders
FROM users AS u
LEFT JOIN orders AS o ON o.user_id = u.id
WHERE u.created_at >= '2026-01-01'
  AND u.active = TRUE
GROUP BY u.id, u.name
ORDER BY orders DESC
LIMIT 10;
`,
  markdown: `# Semalume Playground

Source code becomes a **semantic token stream**, then a theme turns it into color.

- Pick a syntax
- Change the theme
- Watch the same tokens get re-projected

> Every byte belongs to a token, trivia, or an explicit unparsed span.

\`\`\`json
{ "theme": "github", "tokens": 42 }
\`\`\`

See [the themes registry](https://www.semalume.org/themes/).
`,
  shell: `#!/usr/bin/env bash
# Re-render the registry with a different theme
set -euo pipefail

THEME="\${1:-github}"
OUT="dist/themes/\${THEME}.css"

mkdir -p "$(dirname "$OUT")"
for lang in json yaml rust; do
  echo "validating \${lang} with \${THEME}"
  semalume-rs css --theme "build/artifacts/themes/\${THEME}.smlt.json" --vocabulary vocabulary.json > "$OUT"
done
`,
  java: `package org.semalume.example;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Count tokens by semantic role. */
public final class TokenSummary {
    public record Token(int offset, int length, String role) {}

    public static Map<String, Integer> summarize(List<Token> tokens) {
        Map<String, Integer> counts = new HashMap<>();
        for (Token token : tokens) {
            counts.merge(token.role(), 1, Integer::sum);
        }
        return counts;
    }

    public static void main(String[] args) {
        var tokens = List.of(new Token(0, 5, "keyword"));
        System.out.println(summarize(tokens));
    }
}
`,
  swift: `import Foundation

struct Token {
    let offset: Int
    let length: Int
    let role: String
}

func summarize(_ tokens: [Token]) -> [String: Int] {
    var counts: [String: Int] = [:]
    for token in tokens {
        counts[token.role, default: 0] += 1
    }
    return counts
}

let example = Token(offset: 0, length: 5, role: "keyword")
print("Total roles: \\(summarize([example]).count)")
`,
  pdf: `%PDF-1.7
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj

2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj

3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]
   /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>
endobj

4 0 obj
<< /Length 44 >>
stream
BT /F1 24 Tf 72 720 Td (Hello, Semalume!) Tj ET
endstream
endobj

xref
0 6
0000000000 65535 f
trailer
<< /Size 6 /Root 1 0 R >>
startxref
0
%%EOF
`,
  asn1: `-- ASN.1 module sample
SemalumeModule DEFINITIONS AUTOMATIC TAGS ::=

BEGIN

EXPORTS ALL;

Person ::= SEQUENCE {
  name     IA5String (SIZE (1..64)),
  age      INTEGER (0..150) OPTIONAL,
  active   BOOLEAN DEFAULT TRUE,
  role     ENUMERATED { guest, member, admin },
  tags     SEQUENCE OF UTF8String,
  id       OBJECT IDENTIFIER
}

maxValue INTEGER ::= 512
bits BIT STRING ::= '0101 1111'B
hex OCTET STRING ::= '0A 1F C3'H
greeting UTF8String ::= "Hello, ASN.1"
END
`,
  json5: `{
  // trailing commas and comments
  name: 'semalume',
  version: 1.0,
  keywords: ['semantic', 'tokens',],
  engine: { runtime: 'wasm', incremental: true },
}
`,
  kotlin: `data class Token(val offset: Int, val length: Int, val role: String)

fun summarize(tokens: List<Token>): Map<String, Int> {
    val counts = mutableMapOf<String, Int>()
    for (token in tokens) {
        counts[token.role] = (counts[token.role] ?: 0) + 1
    }
    return counts
}

fun main() {
    val tokens = listOf(Token(0, 5, "keyword"))
    println(summarize(tokens))
}
`,
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function sampleFor(language) {
  if (SAMPLE_OVERRIDES[language]) return SAMPLE_OVERRIDES[language]
  const casesPath = join(grammarsRoot, 'languages', language, 'corpus', 'cases.json')
  if (!existsSync(casesPath)) return ''
  const cases = readJson(casesPath)
  const valid = cases.filter((entry) => (entry.tags || []).includes('valid'))
  const pool = valid.length ? valid : cases
  const under = pool.filter((entry) => entry.input.length <= 1600)
  const pick = (under.length ? under : pool).reduce((best, entry) =>
    entry.input.length > best.input.length ? entry : best
  )
  return pick ? pick.input : ''
}

function embeddedClosure(language, seen = new Set()) {
  if (seen.has(language)) return []
  seen.add(language)
  const semanticsPath = join(buildRoot, 'languages', language, `${language}.smls.json`)
  if (!existsSync(semanticsPath)) return []
  const embedded = readJson(semanticsPath).embedded || []
  const out = []
  for (const entry of embedded) {
    const nested = entry.language
    if (!nested || seen.has(nested)) continue
    out.push(nested)
    out.push(...embeddedClosure(nested, seen))
  }
  return [...new Set(out)]
}

function hexToRgb(hex) {
  const value = String(hex || '').replace('#', '')
  if (value.length < 6) return null
  return [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16))
}

function luminance(hex) {
  const rgb = hexToRgb(hex)
  if (!rgb) return null
  const channels = rgb.map((channel) => {
    const value = channel / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

function swatchesFor(theme) {
  const wanted = ['keyword', 'entity.name.function', 'string', 'comment', 'number', 'keyword.constant']
  const byRole = new Map()
  for (const selector of theme.selectors || []) {
    if (Array.isArray(selector.modifiers) && selector.modifiers.length > 0) continue
    if (!byRole.has(selector.role)) byRole.set(selector.role, selector.style || {})
  }
  const picks = []
  for (const role of wanted) {
    const style = byRole.get(role)
    const color = style && style.foreground
    if (color && !picks.includes(color)) picks.push(color)
    if (picks.length >= 5) break
  }
  if (picks.length < 5) {
    const background = theme.base && theme.base.background
    for (const entry of theme.palette || []) {
      const color = entry.value
      if (!color || color === background || picks.includes(color)) continue
      picks.push(color)
      if (picks.length >= 5) break
    }
  }
  return picks.slice(0, 5)
}

function copyLanguage(language, copied) {
  if (copied.has(language)) return
  const sourceDir = join(buildRoot, 'languages', language)
  const grammarPath = join(sourceDir, `${language}.parg.json`)
  const semanticsPath = join(sourceDir, `${language}.smls.json`)
  if (!existsSync(grammarPath) || !existsSync(semanticsPath)) {
    console.warn(`skipping language ${language}: build packages missing`)
    return
  }
  const targetDir = join(outRoot, 'languages', language)
  mkdirSync(targetDir, { recursive: true })
  writeFileSync(join(targetDir, 'grammar.json'), readFileSync(grammarPath))
  writeFileSync(join(targetDir, 'semantics.json'), readFileSync(semanticsPath))
  copied.add(language)
  for (const nested of embeddedClosure(language)) copyLanguage(nested, copied)
}

function main() {
  const languagesDir = join(outRoot, 'languages')
  const themesDir = join(outRoot, 'themes')
  rmSync(languagesDir, { recursive: true, force: true })
  rmSync(themesDir, { recursive: true, force: true })
  mkdirSync(languagesDir, { recursive: true })
  mkdirSync(themesDir, { recursive: true })

  const copied = new Set()
  const languages = []
  for (const language of LANGUAGE_IDS) {
    const manifestPath = join(grammarsRoot, 'languages', language, 'manifest.json')
    if (!existsSync(manifestPath)) {
      console.warn(`skipping language ${language}: manifest missing`)
      continue
    }
    const manifest = readJson(manifestPath)
    const embedded = embeddedClosure(language)
    const missingEmbedded = embedded.filter((nested) => {
      const dir = join(buildRoot, 'languages', nested)
      return !existsSync(join(dir, `${nested}.parg.json`)) || !existsSync(join(dir, `${nested}.smls.json`))
    })
    const usableEmbedded = missingEmbedded.length ? [] : embedded
    copyLanguage(language, copied)
    for (const nested of usableEmbedded) copyLanguage(nested, copied)
    languages.push({
      id: language,
      title: manifest.title || language,
      description: manifest.description || '',
      aliases: manifest.aliases || [],
      embedded: usableEmbedded,
      sample: sampleFor(language),
    })
  }
  writeFileSync(
    join(languagesDir, 'index.json'),
    JSON.stringify({ kind: 'semalume.playground-languages', schema_version: '1.0.0', languages }, null, 2) + '\n'
  )

  const themeNames = []
  const themeSourceDir = join(buildRoot, 'themes')
  for (const name of readdirSync(themeSourceDir)) {
    if (name.endsWith('.smlt.json')) themeNames.push(name.replace(/\.smlt\.json$/, ''))
  }
  themeNames.sort()
  const themes = []
  for (const id of themeNames) {
    const sourcePath = join(themeSourceDir, `${id}.smlt.json`)
    const raw = readFileSync(sourcePath)
    writeFileSync(join(themesDir, `${id}.smlt.json`), raw)
    const theme = JSON.parse(raw.toString('utf8'))
    const background = (theme.base && theme.base.background) || null
    const lum = background ? luminance(background) : null
    themes.push({
      id,
      name: theme.name || id,
      variantOf: theme.variant_of || null,
      background,
      dark: lum === null ? true : lum < 0.4,
      swatches: swatchesFor(theme),
    })
  }
  writeFileSync(
    join(themesDir, 'index.json'),
    JSON.stringify({ kind: 'semalume.playground-themes', schema_version: '1.0.0', themes }, null, 2) + '\n'
  )

  writeFileSync(
    join(outRoot, 'vocabulary.json'),
    readFileSync(join(grammarsRoot, 'vocabulary', 'semalume-vocabulary.json'))
  )

  console.log(
    `playground assets: ${languages.length} languages (+${copied.size - languages.length} embedded), ${themes.length} themes`
  )
}

main()
