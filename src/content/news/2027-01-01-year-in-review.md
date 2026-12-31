---
title: "The Semalume team wishes the community a happy New Year: 2026 in review and the 2027 programme"
description: "Semalume went public on 16 December 2026 and closed the year with a 733-language semantic grammar registry, 80 themes, 33 formatting packages, one Rust engine behind four runtimes, LSP, SMP and MCP surfaces, 380 passing conformance checks, and the first capability matrix and quiet-host benchmark receipt — and the 2027 programme: depth for the top 50 languages, speed and memory parity, the agent surface, and theme accessibility and provenance as first-class receipts."
author: "Semalume"
date: 2027-01-01
subjects:
  - Semalume
  - Syntax Highlighting
---

As 2026 closes and 2027 begins, the Semalume team thanks everyone who
read the specifications, opened the playground, ported or tested a
grammar, filed issues and contributed to the grammars, themes and
runtimes in the first weeks of the project, and wishes the community a
happy New Year. Semalume went public on 16 December 2026 with one
complete language pair and an architecture; in the sixteen days to
31 December the published registry grew to 733 languages, 80 themes and
33 formatting packages at registry 1.0.0, the Rust engine and its Ruby,
Python and TypeScript runtimes shipped release after release, the LSP,
SMP and MCP surfaces landed, and the site published its status receipts
and conformance counts from CI artifacts. The turn of the year also
delivered the first capability matrix for the registry and the first
quiet-host competitive benchmark receipt. This post reviews that record,
states the 2027 programme with its acceptance criteria, and records the
boundaries that remain.

## 2026 in review

### Introducing Semalume

[The introduction](/blog/2026-12-16-introducing-semalume/) stated the
problem and the separation that answers it. Syntax highlighting as
commonly implemented is three concerns tangled in one program: syntax
(where spans begin and end), semantics (what role each span plays), and
style (how a role looks in a given medium). Semalume gives each concern
one home:

- **Syntax** is a PARG grammar — named captures, entry points, embedded
  delegation — compiled to a sealed `.parg.json` artifact.
- **Semantics** is an SMLS classification (`.smls`) that binds a
  grammar's capture paths to semantic roles from a shared vocabulary:
  90 roles and 11 modifiers in vocabulary 1.0.0.
- **Style** is a theme that maps roles and modifiers to a palette,
  compiled to a sealed `.smlt.json` artifact with a fallback chain and
  HTML, print and ANSI outputs.

The contract stated on day one has not changed: every source byte belongs
to a token, trivia, or an explicit unparsed span — one hundred percent
span coverage, no byte silently dropped; recovery keeps malformed code
highlighted; artifacts carry checksums, source hashes, pairing proofs and
provenance; and the token stream is identical across Rust, Ruby, Python
and WebAssembly. Grammars are ported, not rewritten: ANTLR grammars-v4,
tree-sitter grammars and classical lexers serve as sources and oracles,
and Rouge 5.1.0 and Pygments 2.20.0 are tracked as compatibility
oracles and golden corpora.

### The registry: 733 languages, 80 themes, 33 formatting packages

By 31 December the published registry version 1.0.0 carries **846
artifacts**: **733 languages** — each a paired PARG grammar and SMLS
classification with a conformance corpus — **80 themes**, and **33
formatting packages**. The language set records 118 languages with
embedded-language edges (316 edges) and 801 aliases; the themes split 42
dark and 38 light, every one carrying HTML, print and ANSI outputs, with
5,155 selectors and 380 swatches between them. Provenance is recorded for
813 artifacts, the largest upstreams being Pygments (538) and Rouge (261);
the declared licences are BSD-2-Clause and MIT.

The 1.0.0 bundle is a versioned, checksum-locked artifact — a
2,213,549-byte manifest and a 24,267,379-byte tarball — and the site's
published-bundle lock refuses a snapshot that drifts from it. The data
distribution ships a subset builder, lockfiles, offline fetch and
checksum verification; the runtime artifact bundle is 42,575,161 bytes
across 561 files, down from a 54,940,393-byte baseline.

### One engine, four runtimes, one stream

The Rust engine (`semalume-rs`) owns artifact loading and verification,
tokenization, classification, theme resolution, formatting and
presentation; the Ruby (Magnus), Python (PyO3) and TypeScript (WebAssembly)
packages are thin bindings over it. From the first releases on 17 December
to the last on 31 December, `semalume-rs` shipped 46 releases to **v0.1.47**,
Ruby to **v0.1.45**, Python to **v0.1.28**, TypeScript to **v0.1.31**, and
the code-generation package to **v0.1.4**.

Parity is measured, not asserted. The full-registry digest parity receipt
covers 732 languages and 1,464 vectors — 732 valid and 732 malformed, across
8 shards — and reports **1,464 of 1,464 passing, 0 skipped**; a token-stream
parity receipt adds 61 checks over 16 languages, 5,112 tokens and 28
diagnostics, embedded CSS and JavaScript included. The conformance suites
report **380 checks across 4 suites, 380 passed**: format 166, LSP 92,
semantic lint 81, and SMP 41. A separate adversarial-token receipt records
5,688 cases.

The engine also grew the surfaces around the token stream: a compiled-plan
backend whose plans cover json, markdown, adoc, ruby, python, html, css and
javascript with interpreter fallback for unsupported constructs; an
incremental engine over versioned documents with content-addressed
memoisation, windowed tokenization, CST window splicing, memoised
diagnostics and semantic-token full, range and delta queries; declarative
semantic-lint profiles; a typed layout IR and idempotent, token-preserving
formatters; medium-neutral presentation to HTML/CSS, ANSI, LaTeX,
deterministic PDF, DOCX and editor semantic tokens; and a scope-aware
workspace semantic index behind definition, references and rename. On the
protocol side, 2026 closed with LSP 3.18 and 3.19 capability gating, SMP,
an MCP server, workspace indexing, incremental updates and range queries.

### Receipts, benchmarks and the site

The site opened its [status page](/status/) on receipts generated from CI
artifacts rather than typed by hand, alongside the [data page](/data/) with
download verification commands, the [benchmark hub](/benchmarks/), and
aggregate [adoption metrics](/adoption/) that state their method and their
limits. The runtime-optimization receipts from 27–29 December record the
binding lookup, parallel batch, precompile, compiled JSON, compiled plan and
compiled-plan specialization work. The first competitive benchmark receipt,
measured on 28 December, put the starting point plainly: 51 KB of JSON at
933 ms median through the Rust CLI against 14.1 ms for Pygments in-process,
83.8 MB peak RSS against 25.3 MB for Pygments, 5.0 MB for Syntect and
1.7 MB for tree-sitter, and 9.6 ms for a single-edit incremental
re-tokenize against 0.076 ms for tree-sitter's incremental parse on the same
synthetic JSON workload. That receipt recorded that it paired a
fresh-process CLI against warm in-process baselines on a contended host;
the quiet-host receipt that replaced it on 31 December is described below.

### The site and the playground

[semalume.org](https://www.semalume.org) now publishes the [docs](/docs/)
(SML 1–14 specifications), the [grammar catalog](/grammars/) with every
language's ledger row, the [theme catalog](/themes/), the
[playground](/playground/) running the WebAssembly engine over a
5,423,154-byte module with 733 languages, 80 themes and 732 samples, the
[use cases](/use-cases/) and [case studies](/case-studies/), and the
[status receipts](/status/) that carry the conformance, benchmark and
runtime counts quoted above.

## The 2027 programme

The roadmap published on the [why page](/why-semalume/) has four pillars,
and three open issues carried the acceptance criteria for the work. The
programme was opened on 31 December 2026; by the end of that day much of
it had already landed, and its results say as much about the programme's
character as its plans do.

### Depth: deep parsers, semantic overlays and lint for the top 50 languages

The [depth issue](https://github.com/semalume/grammars/issues/209) asked
for a public language capability matrix, deep parser profiles for at least
50 priority languages, semantic-lint profiles, and conformance fixtures for
valid, malformed, embedded, CRLF and Unicode cases, with no regression in
existing language parity. It closed on 31 December with the committed
evidence: the capability matrix is published
(`receipts/language-capability-matrix.json`, 733 languages, regenerated by
`tools/capability_matrix.rb` and gated in CI), 9 semantic-lint profiles with
519 passing checks are in the registry, tailored projections exist for the
47 parser-profile languages, and a blockers catalogue records per-language
owners for the gaps. The matrix reads honestly: of the priority top 50, 12
have a parser available, 6 have semantic lint, 0 have a semantic overlay,
and 1 of 50 meets the target tier. The remaining top-50 deep-parser and
semantic-overlay target is not met and is blocked: 38 priority languages
depend on upstream `parsanol/grammars` capture, entry and skip defects or
missing deep grammars — which cannot be fixed inside the semalume
organisation — plus authored per-language semantic overlays and navigation
conformance receipts. The issue closed as not planned for the unmet depth
target, with the matrix, blockers, profiles and gates standing as the
delivered record.

### Speed and memory

The [engine performance issue](https://github.com/semalume/semalume-rs/issues/123)
set targets on the same machine, in-process warm, same input, with
byte-identical output verified, and the
[quiet-host benchmark issue](https://github.com/semalume/grammars/issues/227)
required the harness, the memory and streaming metrics, and blocking CI
budgets that make the targets checkable. Both closed on 31 December.

The quiet-host receipt (`grammars/receipts/benchmark-competitive.json`,
measured 2026-12-31T17:36Z on a 4-vCPU AMD EPYC 9V45 Ubuntu host, quiet-host
verdict true) covers all the peers — Pygments, Rouge, tree-sitter, Shiki,
Syntect, `@pierre/highlights`, `rill-highlight`, and the Ruby, Python and
TypeScript runtimes — with peak RSS and WebAssembly linear memory, bundle
bytes, streaming time-to-first-token and total latency, and cold-CLI and
warm in-process methods recorded separately. A blocking CI gate
(`tools/check_perf_budget.rb` with `benchmarks/perf-budgets.json`) verified
the committed receipt with 10 measurements within budget, and a contended
run cannot emit an accepted receipt.

The measured numbers are mixed, and the receipt says which is which. On a
50 KB JSON workload, the compiled Rust path tokenizes in **4.82 ms** against
Pygments 7.52 ms (1.56×), Shiki 26.14 ms (5.4×), `@pierre/highlights`
5.63 ms (1.17×), `rill-highlight` 17.57 ms (3.65×), Syntect 59.76 ms
(12.4×) and Rouge 59.36 ms (12.3×); tree-sitter's parse-only latency on
the same text is 5.15 ms; a cold CLI run is 15.67 ms and compiled plan
load is 0.24 ms. On 50 KB of Markdown the in-process engine measures
15.39 ms against Pygments 25.31 ms (1.45×), Shiki 20.84 ms (1.19×),
Syntect 59.74 ms (3.42×) and Rouge 36.69 ms (2.10×) — but
`@pierre/highlights` measures 1.42 ms, so Markdown is 0.081× of that peer,
and the gap is recorded in the receipt as follow-up performance work. The
targets in the issue are therefore not all met; the ones that are measured
green are in the receipt, and the ones that are not are named as gaps
rather than closed by argument.

The engine work behind the gate landed at the same turn of the year:
bounded runtime memory ceilings with an RSS gate, a streaming latency
benchmark with a CI ratio gate and a streaming chunk benchmark, an agent
code-intelligence benchmark with harness integrations, and reproducible
release archives with checksums, an SBOM and a provenance gate.

### The agent surface

The roadmap's agent pillar is to make MCP and SMP the default
code-intelligence substrate for agents: token-budget-aware context,
structured rendering, streaming fences, and scope-grounded tools backed by
conformance tests. The MCP server and the SMP adapter landed in December
and the agent code-intelligence benchmark landed on 31 December; context
budgeting, streaming fences and the wider tool surface are the work that
remains.

### Accessibility and provenance

Accessibility and provenance become first-class receipts rather than prose:
WCAG contrast and theme governance recorded as a theme receipt, and signed
or attested artifact provenance extended for regulated publishing and
supply-chain intake. Reproducible release archives, checksums, an SBOM and
a provenance gate are the first delivery on the provenance side; the theme
receipt is still to be built, and no accessibility certification is
claimed.

## The boundaries

The team also states what remains outside the current work. Depth is the
clearest limit: 47 of the 733 languages use the deep `parser` profile while
685 use the `tokenizer` profile, nine semantic-lint profiles are registered,
and the priority top-50 matrix shows 12 languages with a parser available,
6 with semantic lint, 0 with a semantic overlay and 1 meeting the target
tier; 38 priority languages are blocked on upstream `parsanol/grammars`
defects or missing deep grammars, so the top-50 depth target is recorded as
not planned rather than quietly claimed. Performance is stated the same
way: the quiet-host receipt is one host, one workload pair (50 KB JSON and
Markdown) and two iterations; it does not show a win against every peer —
`@pierre/highlights` is faster on Markdown — and it does not establish
cross-platform rankings. Theme accessibility is not yet gated: contrast and
coverage are reported, not certified, and the project does not claim
certified accessibility. Adoption counts are aggregate, fetched from public
registry APIs, not deduplicated, and include mirror, CI and automated
downloads. Provenance is recorded for 813 artifacts rather than all 846.
No additional runtimes beyond Rust, Ruby, Python and TypeScript are planned
in this cycle. And the 2027 targets are targets: an item is done when its
acceptance criteria pass in CI, its receipts are published and its site
pages have landed, not before.

## Thank you

Semalume stands on projects and communities whose work precedes it:
the Rouge and Pygments teams whose lexers and themes are the compatibility
corpus and the source of most ported grammars; the ANTLR grammars-v4,
tree-sitter and TextMate/Prism projects whose definitions serve as sources
and oracles; the Parsanol authors whose artifact and grammar model carries
the syntax layer; and the Unicode and CLDR work behind the semantic
vocabularies. To everyone who read a specification, ran the playground and
opened or reproduced an issue in the first weeks: thank you. The team
wishes the community a happy New Year and a productive 2027.

## Where to start

- The catalogs: [grammars](/grammars/), [themes](/themes/) and
  [data distribution](/data/)
- The engine and its runtimes: [semalume-rs](https://github.com/semalume/semalume-rs),
  [semalume-ruby](https://github.com/semalume/semalume-ruby),
  [semalume-py](https://github.com/semalume/semalume-py),
  [semalume-ts](https://github.com/semalume/semalume-ts)
- The registries: [grammars](https://github.com/semalume/grammars) and
  [themes](https://github.com/semalume/themes)
- Specifications: [the docs](/docs/) and the
  [docs repository](https://github.com/semalume/docs)
- Try it live: [the playground](/playground/)
- The evidence: [status](/status/), [benchmarks](/benchmarks/) and
  [adoption](/adoption/)
- The 2027 programme and its record: [the roadmap](/why-semalume/),
  [grammars#209](https://github.com/semalume/grammars/issues/209),
  [semalume-rs#123](https://github.com/semalume/semalume-rs/issues/123) and
  [grammars#227](https://github.com/semalume/grammars/issues/227)
