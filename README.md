# Repomix Task Context

English | [简体中文](README.zh-CN.md)

Repomix Task Context (`https://github.com/ningningzuom/repomix-task-context`) is an independent, MIT-licensed derivative of [Repomix](https://github.com/yamadashy/repomix) focused on task-aware code context retrieval under a fixed token budget. This repository is not the official upstream Repomix distribution and is not affiliated with the official Repomix npm package or website.

This tool selects read-only code excerpts to inform developers and AI coding workflows. It does not edit files, generate patches, or fix bugs automatically.

## Contents

- [Problem addressed](#problem-addressed)
- [Features](#features)
- [Prerequisites, clone, and build](#prerequisites-clone-and-build)
- [CLI usage](#cli-usage)
- [Retrieval modes](#retrieval-modes)
- [Optional local vectors](#optional-local-vector-setup)
- [Token budget accounting](#token-budget-accounting-o200k_base)
- [MCP server and tool](#mcp-server-and-select_task_context)
- [Architecture and data flow](#architecture-and-data-flow)
- [Testing and verification](#testing-and-verification)
- [Limitations and security](#limitations-and-security-considerations)
- [Contributing and license](#contributing)

## Problem Addressed

Packing an entire repository into a single prompt works for small projects, but on larger codebases it wastes tokens, dilutes signal with unrelated modules, and can exceed model context windows. When investigating a specific bug, stack trace, or feature change, you usually need a bounded set of relevant files, declarations, and nearby helpers rather than every file on disk.

Repomix Task Context addresses this by ranking local source files against a task description and packing focused excerpts into a JSON array that fits within a caller-defined `o200k_base` token budget.

### Appropriate Use

- Gathering targeted code context for bug triage, stack-frame investigation, or code reading.
- Supplying bounded, structured excerpts to an AI assistant via the local CLI or MCP server.
- Exploring JS/TS declaration boundaries, private `#method` definitions, and local two-hop call links without manually copying files.

### Non-Appropriate Use

- Automated code repair or refactoring (retrieval is read-only and never modifies source files).
- Repository-wide audits, migrations, or compliance reviews where every file must be inspected.
- Scanning very large monorepos from the root without narrowing `--root` or MCP `directory`.
- Relying on built-in security filtering as a guaranteed secret-prevention boundary.

## Features

- **Budgeted retrieval**: Packs ranked code excerpts and JSON metadata strictly within a caller-specified `o200k_base` token budget.
- **Six CLI retrieval modes**: `keyword`, `bm25`, `linked`, `structured`, `trace`, and `semantic` (the MCP tool exposes `linked`, `structured`, `trace`, and `semantic`).
- **JS/TS declaration and call awareness**: Preserves explicit symbol names, prioritizes complete declarations, disambiguates same-name declarations with evidence checks, matches unique private `#method` names, and follows local calls and function arguments up to two hops.
- **Optional local CPU vectors**: Supports hybrid dense + lexical ranking in `semantic` mode using a locally downloaded ONNX model, with caller-supplied English translations (no automatic translation).
- **Read-only source loading**: Applies Repomix default configuration, ignore rules, file caps, and security-check filtering without executing repository-supplied JavaScript, Git hooks, or input processors.
- **CLI and sandboxed MCP integration**: Provides `scripts/task-context/select.mjs` for terminal/script use and `select_task_context` on the standalone fork's MCP server.

## Prerequisites, Clone, and Build

**Requirements**: Node.js `>=22.0.0` and npm (see `package.json`).

This fork is intentionally marked `"private": true` in `package.json` and is not published as a separate npm package. Build it from source rather than using upstream `npx repomix`, which installs the official upstream package, not this fork.

```sh
git clone https://github.com/ningningzuom/repomix-task-context.git
cd repomix-task-context
npm ci
npm run build
```

`npm run build` compiles TypeScript into `lib/` (`lib/index.js`), which is required by both `scripts/task-context/select.mjs` and `bin/repomix.cjs`.

## CLI Usage

The local CLI entry point is `scripts/task-context/select.mjs`. Run the commands from the root of this clone. The multiline examples below use POSIX shell syntax; Windows PowerShell users can run any example on a single line (omit the trailing backslashes).

### Examples

```sh
# Default linked mode against the current repository
node scripts/task-context/select.mjs \
  --root . \
  --task "src/core/taskContext/bundle.ts:50 token counter throws on zero" \
  --budget 4096

# Trace JS/TS declarations and local calls, printing metadata only (no source text)
node scripts/task-context/select.mjs \
  --root src/core/taskContext \
  --task "completeDeclaration borrows tokens for truncated helpers" \
  --mode trace \
  --budget 3072 \
  --summary

# Semantic mode with a non-English task, caller-supplied English translation, and symbol hints
node scripts/task-context/select.mjs \
  --root . \
  --task "解析器如何处理嵌套的私有方法" \
  --translation "how the parser handles nested private methods" \
  --symbol parseDefinitions \
  --mode semantic \
  --budget 2304

# Semantic mode with optional local CPU vectors (requires one-time setup below)
node scripts/task-context/select.mjs \
  --root . \
  --task "find where secret filtering removes suspicious files" \
  --mode semantic \
  --vectors \
  --budget 2304
```

For example, a copyable one-line command for PowerShell or a POSIX shell:

```sh
node scripts/task-context/select.mjs --root src/core/taskContext --task "select relevant code declarations" --mode semantic --budget 2304 --summary
```

### Supported Flags and Defaults

| Flag | Short | Type | Default | Constraints / Notes |
| --- | --- | --- | --- | --- |
| `--task` | `-t` | `string` | *(required)* | 1–2000 characters. Include `path:line` to prioritize a stack frame. Pasted errors starting with `-` and containing whitespace are accepted as a single value. |
| `--root` | — | `string` | `.` | Root directory to scan. |
| `--budget` | — | `integer` | `4096` | `o200k_base` token budget (`1`–`64000` in CLI). |
| `--limit` | — | `integer` | `8` | Maximum selected files (`1`–`30`). |
| `--mode` | — | `string` | `linked` | One of `keyword`, `bm25`, `linked`, `structured`, `trace`, `semantic`. |
| `--summary` | — | `boolean` | `false` | Outputs code-free JSON metadata instead of excerpts. |
| `--translation` | — | `string` | — | `semantic` mode only. Caller-supplied English translation (1–2000 characters). |
| `--symbol` | — | `string` | — | `semantic` mode only; repeatable (up to 5). ASCII JS/TS identifiers (`1`–`80` chars, optional leading `#`). |
| `--vectors` | — | `boolean` | `false` | `semantic` mode only. Opt in to local CPU vector ranking. |

Passing `--symbol`, `--translation`, or `--vectors` with any mode other than `semantic` fails with an error.

### Output Format

- **Default output**: Writes `<tokens> / <budget> tokens, <count> files` to `stderr` and writes the serialized JSON array of excerpts to `stdout` (empty output if nothing matches or fits). Each excerpt object contains `path`, `start`, `end`, `lines`, `matches` (up to 8 matched terms), `code`, and optional `via`, `line`, `symbol`, and `related` (`{ start, end, code }` for a second non-overlapping range in the same file).
- **`--summary` output**: Prints formatted JSON to `stdout` using `scripts/task-context/metadata.mjs`, stripping all source code. Fields include `tokens`, `candidates`, `selected` (per-file ranges, `matches`, `via`, `line`, `symbol`, and `related` start/end only), `links` (when `mode` or `strategy` is `trace`), `strategy`, `acceptedSymbol`, `translation`, and `evidence`. Metadata can still reveal file paths, matching terms, and supplied translations; review it before sharing.

## Retrieval Modes

| Mode | Ranking & Selection Behavior | Budget Policy |
| --- | --- | --- |
| `keyword` | Tokenizes files and query terms (`rank.ts`) and scores direct term overlap. | Fixed per-file share |
| `bm25` | Applies BM25-style term-frequency / inverse-document-frequency scoring with a file-name bonus (`rank.ts`). | Fixed per-file share |
| `linked` | Extends lexical/BM25 ranking by boosting neighboring and linked candidate files (`rank.ts`), recording the source file in `via` and prioritizing explicit `path:line` stack frames. | Fixed per-file share |
| `structured` | Parses JS/TS declarations (`structured.ts`), preserves explicit symbol names, and prioritizes complete matching declarations over arbitrary line windows. | Adaptive (redistributes unused tokens from small files) |
| `trace` | Extends `structured` by following local calls and function arguments up to two hops (`trace.ts`), reporting visible relationships in `links`, and completing relevant declarations/helpers under budget (`borrow.ts`). | Adaptive + surrounding + borrow completion |
| `semantic` | Natural-language retrieval (`semantic.ts`) combining the original `task`, optional caller-provided `translation`, up to 5 JS/TS `symbols`, and optional local vectors. | Trace fallback or hybrid vector + surrounding |

### How `semantic` Mode Resolves Queries

1. **Direct high-signal shortcut**: If `task` contains a standalone symbol name, stack frame, private `#name`, or identifier-shaped tokens, `semantic` first runs `trace`. If a matching symbol or stack line lands in the bundle, it returns immediately (`strategy: "trace"`).
2. **Caller-supplied symbol hints**: Candidate `symbols` are tried in caller-provided order—exact names first, then verified unique private `#name` aliases. Each hint requires a complete declaration in the primary excerpt. Without `vectors`, `suggestion.ts` checks lexical evidence on `task` and `translation` so a guessed same-name declaration cannot hijack relevant context.
3. **Fallback without vectors**: When `--vectors` is omitted, `semantic` runs `trace` over the task and optional English translation (`strategy: "trace"`).
4. **Hybrid vector ranking (`--vectors`)**: Encodes repository files and `translation || task` locally, fuses dense semantic ranks with original and translated `linked` lexical ranks via reciprocal rank fusion (avoiding mixed score scales), applies a single-hop implementation/test peer boost, anchors excerpts on exact multi-term lines or the highest-scoring sliding passage, and records per-file `evidence` (`semanticRank`, `lexicalRank`, `translationRank`, `matchLine`, `passageLine`).

## Optional Local Vector Setup

Vector ranking is opt-in and runs locally on CPU. The selector never downloads models automatically. To enable `--vectors` / `vectors: true`, run the separate dependency install and explicit one-time download:

```sh
npm ci --prefix scripts/task-context/semantic --ignore-scripts
node scripts/task-context/semantic/setup.mjs
```

`setup.mjs` downloads pinned `Xenova/multilingual-e5-small` ONNX assets from Hugging Face and verifies SHA hashes before writing them locally. Runtime retrieval performs **no automatic translation**; when querying a codebase in a non-English language, supply your own English rendering via `--translation` (CLI) or `translation` (MCP).

In-process passage embeddings are cached in memory by SHA-256 digest (up to 24,000 entries); queries are not cached, repository text is not written to disk, and each new process starts with an empty cache. Calling `--vectors` before setup fails cleanly with `ERR_TASK_MODEL_UNAVAILABLE`.

## Token Budget Accounting (`o200k_base`)

Token counting uses `TokenCounter('o200k_base')` (`src/core/taskContext/bundle.ts`). The budget covers the **entire serialized JSON array** returned to the caller—including JSON brackets, commas, quotes, paths, line numbers, `matches`, `via`, `symbol`, `related`, and code text.

When appending an excerpt pushes the serialized JSON array past `budget`, `bundle.ts` refits the excerpt directly against the serialized string so token boundaries across JSON punctuation cannot cause an overrun. Note that this count measures only the returned evidence bundle, not your LLM's total system prompt, conversation history, or response quota.

## MCP Server and `select_task_context`

This fork's MCP server exposes `select_task_context` when run from your local build with `--mcp` and `--sandbox`. See [website/client/src/en/guide/mcp-server.md](website/client/src/en/guide/mcp-server.md) for general `--mcp` and `--sandbox` usage.

**Important**: Upstream `npx repomix --mcp` runs the official Repomix package, not this fork. To use this fork's `select_task_context` implementation, point your MCP client directly at this clone's built binary:

```sh
node /absolute/path/to/repomix-task-context/bin/repomix.cjs --mcp --sandbox /absolute/path/to/project
```

### MCP Client Configuration Example

Pass the command and each argument separately in your MCP client JSON:

```json
{
  "mcpServers": {
    "repomix-task-context": {
      "command": "node",
      "args": [
        "/absolute/path/to/repomix-task-context/bin/repomix.cjs",
        "--mcp",
        "--sandbox",
        "/absolute/path/to/project"
      ]
    }
  }
}
```

### `select_task_context` Input Schema

Defined in `src/mcp/tools/selectTaskContextTool.ts` (annotated `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`):

| Field | Type | Default | Constraints |
| --- | --- | --- | --- |
| `directory` | `string` | `"."` | Relative to the `--sandbox` root; paths escaping the sandbox are rejected. |
| `task` | `string` | *(required)* | Trimmed, 1–2000 characters. Include `path:line` to prioritize a stack frame. |
| `budget` | `integer` | `4096` | `128`–`64000` (`o200k_base` tokens for the returned JSON bundle). |
| `limit` | `integer` | `8` | `1`–`30` files. |
| `mode` | `enum` | `"linked"` | `"linked" \| "structured" \| "trace" \| "semantic"`. (`keyword` and `bm25` are intentionally omitted from the MCP enum.) |
| `translation` | `string` | *(optional)* | `semantic` mode only. Caller-supplied English translation (1–2000 chars); no automatic translation. |
| `symbols` | `string[]` | *(optional)* | `semantic` mode only. Up to 5 ASCII JS/TS identifiers (`^(?=.{1,80}$)#?[a-zA-Z_$][a-zA-Z0-9_$]*$`). |
| `vectors` | `boolean` | *(optional)* | `semantic` mode only; defaults to `false`. Requires local vector setup. |

The tool returns a single text block containing the JSON array of excerpts, or `"[]"` when nothing matches or fits.

### Valid MCP Tool Call Example

```json
{
  "directory": "src/core/taskContext",
  "task": "disambiguate same-name declarations when a symbol hint is guessed",
  "mode": "semantic",
  "symbols": ["createSuggestion"],
  "budget": 3072,
  "limit": 6
}
```

## Architecture and Data Flow

### Module Responsibilities

- **`src/core/taskContext/local.ts`**: `loadSources` collects files using Repomix default configuration and ignore files, filters to common source extensions (`.js`/`.jsx`/`.ts`/`.tsx`/`.mjs`/`.cjs`/`.mts`/`.cts`, `.vue`, `.svelte`, `.py`, `.rs`, `.go`, `.java`, `.kt`, `.rb`, `.php`, `.c`, `.h`, `.cpp`, `.cs`, `.sh`, `.sql`, `.css`, `.scss`, `.html`, `.swift`, `.dart`), skips dot-prefixed path components, enforces caps of 256 KiB per file, 10,000 paths, and 64 MiB total, and filters suspicious files via `runSecurityCheck`. `selectLocalContext` dispatches to the requested mode.
- **`src/core/taskContext/rank.ts`**: Tokenization, query term extraction, `keyword`/`bm25`/`linked` ranking, stack-frame prioritization, and neighbor boosting.
- **`src/core/taskContext/structured.ts`**, **`definitions.ts`**, **`definitionLookup.ts`**: JS/TS declaration parsing, lookup, explicit symbol preservation, and complete-declaration prioritization.
- **`src/core/taskContext/trace.ts`**: Follows local calls and function arguments up to two hops and computes `visibleLinks` for selected excerpts.
- **`src/core/taskContext/borrow.ts`**: Optional post-pass (`completeDeclaration`) that reallocates budget to finish truncated relevant declarations and helpers.
- **`src/core/taskContext/suggestion.ts`**: Evidence checks for same-name declarations so weak symbol hints do not override stronger lexical context.
- **`src/core/taskContext/semantic.ts`**, **`embeddings.ts`**, **`passages.ts`**: Natural-language orchestration, optional local ONNX embedding and SHA-256 LRU caching, reciprocal rank fusion, peer boosting, and sliding passage anchoring.
- **`src/core/taskContext/bundle.ts`**: `o200k_base` token counting, primary/related excerpt windowing, fixed/adaptive/surrounding packing, and serialized-JSON budget refitting.
- **`scripts/task-context/select.mjs`**, **`metadata.mjs`**: CLI wrapper and code-free `--summary` serializer.
- **`src/mcp/tools/selectTaskContextTool.ts`**: Sandboxed MCP tool wrapper and Zod validation.

### Data-Flow Diagram

```text
CLI (scripts/task-context/select.mjs)
  or MCP (src/mcp/tools/selectTaskContextTool.ts + sandbox check)
        |
        v
selectLocalContext (src/core/taskContext/local.ts)
  |-- loadSources: Repomix defaults/ignores -> source extension & dot-path filter
  |                -> <=256 KiB/file, <=10,000 files, <=64 MiB total
  |                -> runSecurityCheck filter (no repo JS/hooks executed)
  |-- createCounter: TokenCounter('o200k_base')
        |
        +--> keyword / bm25 / linked ----------> rank.ts
        |                                           |
        +--> structured / trace ---------------> structured.ts + definitions.ts
        |                                           + trace.ts (<=2 hops, visibleLinks)
        |                                           |
        +--> semantic -------------------------> semantic.ts (+ suggestion.ts)
                                                    |-- direct trace / symbol hints
                                                    +-- optional vectors: embeddings.ts + passages.ts
                                                    |
                                                    v
                                        bundle.ts (packCandidates)
                                          |-- primary & related excerpts
                                          |-- exact serialized JSON o200k_base refit
                                          +-- borrow.ts (completeDeclaration under budget)
                                                    |
                                                    v
                               JSON excerpt array (stdout / MCP text)
                                 or code-free JSON summary (--summary via metadata.mjs)
```

## Testing and Verification

Run the test suite after building:

```sh
npm test -- --run
```

On slower Windows machines, limit worker concurrency:

```sh
npm test -- --run --maxWorkers=4
```

Verification status for this public snapshot:

- Build and CLI smoke check verified (for example, a sample `--mode semantic --budget 2304` run on this repository returned `2294 / 2304` tokens across `8` selected files; this is a functional smoke check, not a benchmark claim).
- 152 focused task-context and MCP tool tests passed; the sandboxed MCP server also started and returned four excerpts from a real `select_task_context` call.
- Full sanitized Windows test suite retest: 2,694 passed, 33 skipped (4 upstream credential-shaped fixture test files are withheld from this public snapshot).

This repository does **not** claim a validated, generalized bug-repair success rate. Private evaluation datasets, model answer logs, and unreleased research prototypes are intentionally excluded from this public repository.

## Limitations and Security Considerations

- **Incomplete recall**: Heuristic lexical, AST, and vector retrieval can miss relevant code—especially in languages without JS/TS declaration parsing, across dynamic dispatch, or beyond two local trace hops.
- **Scope and resource cost**: Pointing `--root` or `directory` at an overly broad tree increases scanning, parsing, and optional CPU vector-encoding latency, and can hit the 10,000-file or 64 MiB limits. Scope queries to the relevant package or subdirectory.
- **Budget semantics**: Token limits apply strictly to the returned JSON evidence bundle, not total LLM context or billing usage.
- **Secret filtering is best-effort**: `runSecurityCheck` filters flagged files, but it is not a guarantee against leaking secrets or sensitive literals.
- **Untrusted source text**: Repository code and comments can contain arbitrary or adversarial text (including prompt-injection strings). Treat all returned excerpts as untrusted data.
- **Read-only execution boundary**: For task-context queries, `loadSources` relies on Repomix default configuration and ignore rules and does not execute repository-supplied JavaScript, Git hooks, or input processors.

## Contributing

Bug reports, test cases, and focused pull requests are welcome at `https://github.com/ningningzuom/repomix-task-context`. Before opening a pull request, run `npm run build` and `npm test -- --run` (or `--maxWorkers=4` on Windows) and avoid submitting private datasets, logs, or credentials.

## License and Attribution

Released under the MIT License; see [LICENSE](LICENSE).

**Upstream project:** [Repomix](https://github.com/yamadashy/repomix), created and maintained by Kazuki Yamada ([@yamadashy](https://github.com/yamadashy)) and contributors. Upstream copyright notices and the MIT License remain intact.

**Independent derivative:** [Repomix Task Context](https://github.com/ningningzuom/repomix-task-context), maintained by [@ningningzuom](https://github.com/ningningzuom). The task-aware retrieval extensions are developed independently of upstream Repomix. This repository is not affiliated with, endorsed by, or maintained by the official Repomix project.
