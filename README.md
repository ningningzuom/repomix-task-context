# Repomix Task Context

An independent, MIT-licensed derivative of [Repomix](https://github.com/yamadashy/repomix) focusing on task-aware code context selection for AI coding workflows. This repository is not the official upstream distribution.

## What this fork adds

- Task-driven retrieval: select relevant code with a fixed token budget instead of packing the entire repository.
- Keyword, BM25, linked, structured, trace and semantic retrieval modes.
- Evidence-based declaration selection, private method matching, same-name disambiguation and linked helper context.
- A local CLI and MCP tool for integrating task-aware retrieval into AI coding workflows.
- Unit and integration tests for retrieval and tool behavior.

## Quick start

Requirements: Node.js and npm. From this repository:

```sh
npm ci
npm run build
node scripts/task-context/select.mjs --root . --task "find relevant source for a bug" --budget 2304 --mode semantic
```

The optional vector mode needs its separate local model setup:
```sh
npm ci --prefix scripts/task-context/semantic --ignore-scripts
node scripts/task-context/semantic/setup.mjs
```

Run tests with `npm test -- --run`. See the [MCP guide](website/client/src/en/guide/mcp-server.md) for tool usage.

## Scope and evaluation

This public snapshot contains the stable implementation and repository tests. Private experiment datasets, model responses, historical repair examples, internal notes, and unverified research prototypes are intentionally not distributed. The project does not claim a generalized model repair success rate.

## Attribution

Based on Repomix by Kazuki Yamada and contributors (upstream MIT license). See [LICENSE](LICENSE). All upstream copyright notices remain applicable. This derivative is not affiliated with the official Repomix npm package or website. Build from source; no package has been published for this fork.
