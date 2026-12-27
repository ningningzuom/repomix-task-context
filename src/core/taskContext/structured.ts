import path from 'node:path';
import type { RawFile } from '../file/fileTypes.js';
import { type ContextOptions, candidatesFor, type PackCandidate, packCandidates } from './bundle.js';
import { createDefinitionLookup, isSemanticTest, isTest, mentions } from './definitionLookup.js';
import { type Definition, grammar, type parseDefinitions } from './definitions.js';
import { type Candidate, type TaskIndex, terms } from './rank.js';
import { type Instance, preferredInstances, type Suggestion } from './suggestion.js';
import { traceCalls, visibleLinks } from './trace.js';

export type StructuredOptions = Omit<ContextOptions, 'mode'> & { trace?: boolean };
type Stage = 'symbols' | 'syntax' | 'adaptive' | 'surrounding' | 'eager';

function moduleName(file: string) {
  const stem = path.posix.basename(file).replace(/(?:\.(?:spec|test|test-d))?\.[^.]+$/, '');
  return ['index', 'test', 'spec'].includes(stem) ? path.posix.basename(path.posix.dirname(file)) : stem;
}

export function standaloneName(task: string) {
  const normalized = task.trim().normalize('NFKC');
  if (/^[a-zA-Z_$][\w$]*$/.test(normalized)) return normalized;
}

function identifiers(task: string, requestedPrivate?: string[]) {
  const words = task.normalize('NFKC').match(/#?[a-zA-Z_$][\w$]*/g) ?? [];
  const privateNames = new Set(requestedPrivate ?? words.filter((w) => w.startsWith('#')));
  const plain = words.filter((w) => !w.startsWith('#') && !privateNames.has(`#${w}`));
  const requested = new Set(
    plain.filter((w) => /[a-z\d][A-Z]|[_$]/.test(w) || task.includes(`${w}(`) || task.includes(`\`${w}\``)),
  );
  const standalone = standaloneName(task);
  if (standalone && plain.includes(standalone)) requested.add(standalone);
  const explicit = words.length === 1 ? new Set(plain) : new Set(requested);
  const ordinary = new Set(plain.filter((w) => w.length >= 3 && terms(w).length > 0));
  return { explicit, ordinary, privateNames, requested, standalone };
}

// Lexical prefilter only. Comments, example calls and strings cannot trigger
// a declaration bonus without a matching name in the syntax tree.
function mentionsDeclaration(content: string, explicit: Set<string>) {
  if (!explicit.size) return false;
  for (const match of content.matchAll(
    /(?:\b(?:function\*?|const|let|var|class|type|interface|enum)\s+|^[ \t]*(?:(?:public|private|static|async)[ \t]+)*)([\w$]+)(?=\s*[(<=:{])/gm,
  )) {
    if (explicit.has(match[1])) return true;
  }
  return false;
}

function chooseDefinition(definitions: Definition[], file: Candidate, names: Set<string>, privateNames: Set<string>) {
  const possible = definitions.filter((d) =>
    file.line ? d.start <= file.line && d.end >= file.line : names.has(d.name),
  );
  if (file.line) {
    // A compact class can share its entire line range with a method.
    const methods = possible.filter((d) => d.name.startsWith('#'));
    const named = methods.filter((d) => privateNames.has(d.name));
    if (named.length === 1) return named[0];
    if (methods.length > 1) return;
    return possible.sort((a, b) => a.end - a.start - (b.end - b.start))[0];
  }
  return possible[0];
}

interface LookupOptions {
  readDefinitions?: typeof parseDefinitions;
  lookup?: ReturnType<typeof createDefinitionLookup>;
  requestedPrivate?: string[];
}

export async function selectStructuredContext(
  files: RawFile[] | TaskIndex,
  options: StructuredOptions,
  count: (s: string) => number,
  signal?: AbortSignal,
  stage: Stage = 'surrounding',
  deps: LookupOptions = {},
) {
  return selectStructured(files, options, count, signal, stage, deps);
}

// Keep a bounded pool for parsing. The initial ranking is still available
// if a language isn't installed or a partially edited file doesn't parse.
export async function selectStructured(
  files: RawFile[] | TaskIndex,
  options: StructuredOptions,
  count: (s: string) => number,
  signal: AbortSignal | undefined,
  stage: Stage,
  deps: LookupOptions & { fullTask?: string; candidate?: string; suggestion?: Suggestion },
) {
  signal?.throwIfAborted();
  const ranked: PackCandidate[] = candidatesFor(files, { ...options, mode: 'linked' });
  const { explicit, ordinary, privateNames, requested, standalone } = identifiers(
    deps.fullTask ?? options.task,
    deps.requestedPrivate,
  );
  const limit = options.limit ?? 8;
  const lookup = deps.lookup ?? createDefinitionLookup(files, limit, signal, deps.readDefinitions);
  const pool = new Set<PackCandidate>();
  // A stop word or a one-letter identifier has no lexical score. Keep
  // unverified mentions out of the ranking even when the task names it.
  const unranked = stage === 'surrounding' && standalone && explicit.has(standalone) && !terms(standalone).length;
  if (unranked) {
    const sources = Array.isArray(files) ? [...files] : files.snapshot();
    sources.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    for (const file of sources) {
      if (pool.size >= limit + 8) break;
      if (grammar(file.path) && !isTest(file.path) && mentions(file.content, standalone))
        pool.add({ ...file, score: 0, matches: [] });
    }
  }
  const exactPaths = ranked.filter((f) => explicit.has(moduleName(f.path)));
  for (const file of exactPaths.slice(0, limit)) pool.add(file);
  for (const file of ranked) {
    if (pool.size >= limit + 8) break;
    if (grammar(file.path) && !isTest(file.path) && mentionsDeclaration(file.content, explicit)) pool.add(file);
  }
  // Compact class methods may not match the line-oriented prefilter.
  // Spend remaining slots on whole-name mentions for a standalone query.
  if (stage === 'surrounding' && standalone && explicit.has(standalone)) {
    for (const file of ranked) {
      if (pool.size >= limit + 8) break;
      if (grammar(file.path) && !isTest(file.path) && mentions(file.content, standalone)) pool.add(file);
    }
  }
  for (const file of ranked.slice(0, limit)) pool.add(file);
  const peak = ranked[0]?.score ?? 0;
  const matches = new Set<string>();
  const instances: Instance[] = [];
  const suggestion = deps.suggestion;
  function promote(file: PackCandidate, def: Definition) {
    if (unranked) ranked.push(file);
    if (stage !== 'symbols') file.definition = def;
    if (!file.line) {
      file.score += peak * (explicit.has(def.name) ? 1.1 : 0.4);
      matches.add(def.name);
    }
  }
  for (const file of pool) {
    signal?.throwIfAborted();
    if (isTest(file.path) || !grammar(file.path)) continue;
    const stem = moduleName(file.path);
    const names = new Set(explicit);
    if (ordinary.has(stem)) names.add(stem);
    if (!names.size && !file.line) continue;
    const definitions = await lookup.readDefinitions(file);
    if (!definitions) continue;
    if (suggestion && !file.line && names.has(suggestion.name)) {
      const local = definitions.filter((d) => d.name === suggestion.name);
      if (local.length) {
        for (const def of local) instances.push({ file, def });
        continue;
      }
    }
    const def = chooseDefinition(definitions, file, names, privateNames);
    if (!def || (def.name.startsWith('#') && isSemanticTest(file.path))) continue;
    promote(file, def);
  }
  if (suggestion) {
    for (const { file, def } of preferredInstances(instances, suggestion.queries))
      if (!file.definition) promote(file, def);
  }
  // A private method may have no lexical score at all. Only a verified
  // declaration can enter the ranking this way, and frames stay pinned.
  for (const name of privateNames) {
    signal?.throwIfAborted();
    const match = await lookup.findPrivate(name);
    if (!match) continue;
    let file = ranked.find((f) => f.path === match.file.path);
    if (file?.line || file?.definition?.name.startsWith('#')) continue;
    if (!file) {
      file = { ...match.file, score: 0, matches: [] };
      ranked.push(file);
    }
    if (stage !== 'symbols') file.definition = match.definition;
    file.score += Math.max(1, peak) * 1.1;
    explicit.add(name);
  }
  signal?.throwIfAborted();
  for (const file of ranked) {
    if (isTest(file.path) && matches.has(moduleName(file.path))) file.score += peak * 0.6;
  }
  ranked.sort((a, b) => Number(Boolean(b.line)) - Number(Boolean(a.line)) || b.score - a.score);
  // Capture eligibility before tracing can add helper definitions.
  const eligible =
    stage === 'surrounding'
      ? new Set(
          ranked.filter((f) => {
            const name = f.definition?.name;
            if (!name) return false;
            return deps.candidate ? name === deps.candidate : f.line || requested.has(name) || privateNames.has(name);
          }),
        )
      : undefined;
  const links = options.trace
    ? await traceCalls(
        files,
        ranked,
        limit,
        traceSeeds(ranked.slice(0, limit), explicit, stage),
        signal,
        suggestion?.name,
      )
    : [];
  signal?.throwIfAborted();
  const policy =
    stage === 'symbols' || stage === 'syntax' ? 'fixed' : stage === 'adaptive' ? 'adaptive' : 'surrounding';
  const result = packCandidates(ranked, options, count, policy, eligible);
  if (eligible) suggestion?.capture(eligible, ranked);
  signal?.throwIfAborted();
  // Navigation hints are separate from the exact JSON bundle sent to a model.
  const selected = new Set(result.chosen.filter((f) => f.symbol).map((f) => f.path));
  const definitionLines: Record<string, number> = {};
  for (const file of ranked) {
    if (file.definition && selected.has(file.path)) definitionLines[file.path] = file.definition.start;
  }
  return { ...result, definitionLines, links: visibleLinks(links, result.chosen) };
}

// Keep named entries and their already-ranked tests ahead of new helpers.
// A word in prose can also be the name of a completely unrelated API.
function traceSeeds(top: PackCandidate[], explicit: Set<string>, stage: Stage) {
  const entries = top.filter((f) => f.definition);
  const frames = top.filter((f) => f.line);
  if (stage === 'eager') return { roots: entries.slice(0, 3), pinned: frames };
  const named = entries.filter((f) => f.definition && explicit.has(f.definition.name));
  const names = new Set(entries.map((f) => f.definition?.name));
  const roots = entries
    .filter(
      (f) =>
        !named.length ||
        f.line ||
        named.includes(f) ||
        named.some((n) => n.definition?.name.startsWith(f.definition?.name ?? '')),
    )
    .slice(0, 3);
  const pinned = top.filter((f) => f.line || f.definition || (isTest(f.path) && names.has(moduleName(f.path))));
  return { roots, pinned };
}
