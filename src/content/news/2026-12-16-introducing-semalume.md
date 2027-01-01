---
title: "Introducing Semalume: semantic syntax highlighting, open and portable"
description: "Semalume turns source code into semantic token streams from portable grammar and classification artifacts, with one engine behind every runtime."
author: "Semalume"
date: 2026-12-16
subjects:
  - Semalume
  - Syntax Highlighting
---

Semalume turns source code into semantic token streams. You describe a
language's syntax as a portable PARG grammar, bind its captures to
semantic roles with the SMLS classification language, and render the
result through themes for HTML, PDF, terminals, and editors — one
artifact model and one engine behind every runtime. We named it after
the themes' seam of light: highlighting as an illuminated layer over
text whose meaning comes from structure. The tagline says it plainly:
semantic syntax highlighting, open and portable. Semalume is an open
source project of Ribose, and this first public announcement arrives
alongside the artifact formats and the ledgers in which we track the
project's work.

## The problem with highlighting

Syntax highlighting as commonly implemented is one program built from
three concerns that should never have been merged. The first is syntax:
which spans of the source form a keyword, a string, a function name.
The second is semantics: what role each span plays in the language —
which identifier is a declaration, which is a reference, which string is
a documentation comment. The third is style: what color, weight, and
slant a role receives in a given medium.

In the tools most editors and documentation systems carry, those three
are tangled. The syntax is a regex state machine whose rules blend
matching with decoration; the semantics, where they exist at all, are
hand-annotated exceptions inside the same machine; and the style is
colors embedded directly in the grammar's rules. The consequences
follow from the tangle. A grammar written for one highlighter is not
usable in another because each runtime implements the matching machine
differently. You cannot restyle a palette without editing the grammar.
And adding a semantic distinction — separating a declared name from a
called name so that you can style the two differently — means editing
every grammar that uses it. Why should changing a color mean editing a
grammar?

Semalume separates the three layers so each has one home. A grammar
answers only the question of where syntax spans begin and end. A
classification binds spans to named semantic roles from a shared
vocabulary. A theme maps roles to styles for a medium — screen, print,
or terminal. None embeds the others, so you can change any layer without
touching the rest.

## Syntax: PARG grammars

The syntax layer is built on PARG, the grammar and artifact format of
the Parsanol parsing toolkit. You declare a language grammar in PARG's
edition-2 rules with named captures and named entry points, and you
carry in-file accept and reject tests that state what the grammar
accepts and refuses. The grammar source compiles to a sealed artifact —
`.parg.json` — of a versioned shape: it carries the entries, tables,
the embedded source and its hash, the compiler version, the Unicode
tables it depends on, the semantics hash, and checksums of its content.
When a runtime loads the artifact, it verifies it byte-for-byte and can
tell you which grammar, at which compilation, produced every token.

We port our grammars rather than rewriting them, and the provenance
discipline is explicit. Existing definitions of each language — ANTLR
grammars-v4, tree-sitter grammars, and classical lexers — serve as
sources and as oracles. We port ANTLR grammars with action and predicate
stripping, PEG conflict fixes, lint, and provenance pins. We harvest
tree-sitter queries for semantic-role bindings. TextMate, Prism,
Pygments, and Rouge definitions serve as compatibility oracles and
golden token corpora. None of them is the semantic parser: the contract
is that every source byte belongs to a token, trivia, or an explicit
unparsed span — one hundred percent span coverage, with no byte silently
dropped — and a grammar that recovers from malformed code keeps
highlighting the rest of the block instead of failing it.

The concrete target for the port is Rouge, the Ruby highlighter that
decades of documentation tooling has standardized on. Rouge 5.1.0
defines 234 lexers and thirteen theme classes; we track every lexer in
the [grammar ledger](/grammars/) and every theme in the
[theme ledger](/themes/) against its Semalume counterpart, recording the
status of each row — pending, in progress, verified — in the open. The
port's purpose is compatibility with the tooling corpus, not imitation
of its internals: where Rouge reaches for an imperative regex state
machine, the Semalume grammar states portable declarative rules, and the
corpus of Rouge's output serves as the golden test that the new grammar
behaves the same.

## Semantics: the SMLS classification

The semantic layer is written in the Semalume semantics DSL. You declare
a semantics source — the `.smls` file — with the language it classifies
and the grammar source it binds (`grammar "ruby.parg"`), naming the
grammar and its entry rule. Its rules map capture paths — a position in
a grammar's parse tree, such as a class definition's name or a method
definition's identifier — to semantic scope roles from a shared
vocabulary: `keyword.control`, `entity.name.function`, `string.quoted`,
and the rest of a roster that currently holds ninety roles and eleven
modifiers. The classification can compose languages through grammar
delegation: a string whose contents are an expression delegates to
another grammar and entry, so embedded languages are parsed structurally
rather than matched with regular expressions. You can also give a
classification its own tests, stating inputs and the token roles they
must produce.

The compiler turns a semantics source into `.smls.json`, a package that
carries the language, the vocabulary version, the compiler identity,
the grammar pairing (file, entry, checksum, and source hash), the
defaults, the bindings, the embedded delegations, diagnostics, and a
checksum over the whole. Compiled JSON packages are build outputs; we
author sources in DSLs. The compiler pairs the grammar and
classification by checksums and source hashes, so a classification
cannot silently bind a grammar it was not compiled against — the
artifact states the pairing and the runtime verifies it.

This separation is what makes the semantic distinction usable. Because
roles come from a shared vocabulary, different languages' identifiers
land in comparable categories: a function declaration is a
declaration-role name in every language, so a theme styles it
identically everywhere without knowing the language, and a new language
joins the roster by binding its grammar's captures to the same roles.

## Style: sealed theme artifacts

The style layer is theme data, compiled to `.smlt` artifacts. A theme
carries a palette, base foreground and background, and selectors that
match semantic roles and modifiers to styles. It declares a fallback
chain and media outputs — HTML, print, and ANSI terminal, the latter in
truecolor, 256-color, and 16-color forms — so one theme serves your
screen, your paper, and your console. Themes carry provenance: the
extraction records the source theme family, the version it was derived
from, and the license. Rouge-derived themes record Rouge's MIT license
and the Pygments notice. We represent variants as named `variant_of`
relations rather than duplicated artifacts. So far we have extracted
twenty-five theme artifacts from Rouge 5.1.0, alongside a token-role
mapping table that records how Rouge's token taxonomy corresponds to the
Semalume vocabulary.

Because themes match roles rather than grammar rules, changing a palette
never touches a grammar, and a theme written for one medium is usable in
another; a terminal theme and a print theme differ in their media blocks
and agree in their role bindings.

## One engine, every runtime

Semalume's implementation is organized around one Rust engine. The
engine owns artifact loading, parsing orchestration, tokenization,
classification, theme resolution, and serialization — everything that
could otherwise drift between runtimes is one implementation. The
language runtimes are thin bindings over that core: the Ruby gem through
Magnus, the Python package through PyO3, the TypeScript package through
WebAssembly. The contract we state in the project's principles is that
the token stream is identical across Rust, Ruby, Python, and WebAssembly
— the same artifacts verify, the same tokens result, the same theme
resolution applies, in every binding.

A token stream is produced from the artifacts in five steps. The engine
loads the sealed grammar and classification artifacts and verifies their
checksums and pairing hashes. It parses the source with the grammar
through the Parsanol engine, producing a tree in which every byte is
accounted for: tokens, trivia, or explicit unparsed spans. It binds the
tree's captures to semantic roles according to the classification,
including delegations that hand an embedded language's span to another
grammar and entry. It resolves roles and modifiers against the theme for
the requested medium, and it serializes the stream — token spans with
roles, and, when rendering, styled output for HTML, CSS, print, or ANSI
terminals. Each step reads its inputs from artifacts; nothing in the
pipeline depends on a plugin's private state, which is why two runtimes
given the same artifacts cannot disagree.

A companion code-generation project explores compiling a grammar and
classification to Rust source — a compiled highlighting backend that
trades artifact loading for compiled code where a host wants speed. The
artifact model makes this possible without a second definition of the
language: the code generator reads the same sealed artifacts the
runtimes read.

## The vocabulary, and where the project stands

The semantic vocabulary is versioned alongside the artifacts: version
1.0.0 defines ninety roles and eleven modifiers, and an artifact records
the vocabulary version it was compiled against, so a classification's
meaning is pinned to a stated vocabulary as surely as a grammar is
pinned to its checksum. The roles follow the naming conventions that
decades of editor and highlighter practice converged on — the dotted
scope strings such as `keyword.control` and `entity.name.function` that
TextMate grammars popularized and that you and other theme authors
already recognize — while the modifiers (declaration, definition,
deprecated, and their kin) carry the distinctions that plain scopes could
not express. A theme therefore matches a vocabulary it already
understands, and a language port speaks that vocabulary from its first
day.

The port ledger is our map and our measure. Rouge 5.1.0 defines 234
lexers across direct regex lexers, template lexers, and inherited forms,
alongside thirteen theme classes with twenty-five named variants and a
taxonomy of eighty-three token types. Each lexer is a row in the ledger
with its provenance source, and we move a row from pending to verified
only when the port's grammar produces the golden corpus's tokens across
the test inputs. The same discipline governs the theme extraction and
the token-role mapping table that records how Rouge's taxonomy
corresponds to Semalume's roles.

We will say plainly where we are: Semalume is early. The public site
publishes the [product's definition](/why-semalume/), the [docs](/docs/),
and the [grammar](/grammars/) and [theme](/themes/) catalogs. The first
complete language pair is JSON: its PARG grammar, its SMLS
classification, sealed artifacts, and a conformance corpus exist in the
[grammars repository](https://github.com/semalume/grammars), exercising
the whole pipeline from source text through tokens to a theme. The
[theme catalog](/themes/) holds the twenty-five extracted artifacts. The
libraries exist in initial form — the Rust engine with artifact
verification, tokenization, recovery, and HTML, CSS, and ANSI rendering;
the Ruby classification compiler with its parser, linter, and validator.
The remaining runtimes, the broad lexer port, and the theme extraction
backlog are the project's roadmap, tracked in the open repositories, and
the ledgers record each language and theme honestly as pending until we
verify its port against the golden corpus.

## Availability

Semalume lives in the [semalume GitHub organization](https://github.com/semalume),
where we develop the engine, the per-language repositories, the
grammars, and the themes in the open under the BSD 2-Clause license. You
can read the documentation and catalog pages on this site, including the
[grammar catalog](/grammars/) with each language's ledger status and the
[theme catalog](/themes/) of sealed artifacts. We maintain the
specifications of the artifact formats and the classification language
alongside the implementations, so a port in any language reads the same
contract the reference engine enforces.

If you run a standards or documentation pipeline and you want
highlighting as data — grammars as portable artifacts, semantics as
bindings to a shared vocabulary, themes as sealed files, and one
engine's token stream behind every runtime — you can adopt the model
language by language as each port lands. Each port must satisfy the same
contract: one hundred percent span coverage, verified artifacts, and an
identical stream across runtimes. The ledgers publish exactly how far
each port has come.

## Try it

You can install the Ruby compiler and the JSON language package from your
terminal today:

```console
gem install semalume
semalume data install json
semalume data install theme:github
semalume data list
```

The [docs](/docs/) walk through tokenizing and rendering from the
installed artifacts, and the [playground](/playground/) runs the same
WebAssembly engine in your browser. File issues in the relevant
repository, and check the [status page](/status/) for the latest
conformance receipts.
