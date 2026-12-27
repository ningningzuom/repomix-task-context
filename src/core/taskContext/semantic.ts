import type { RawFile } from '../file/fileTypes.js';
import { type ContextOptions, candidatesFor, type PackCandidate, packCandidates } from './bundle.js';
import { createDefinitionLookup, isSemanticTest } from './definitionLookup.js';
import { parseDefinitions } from './definitions.js';
import { type Embed, embedLocal } from './embeddings.js';
import { filePassage, windows } from './passages.js';
import { type Candidate, createTaskIndex, queryTerms, strongestMatch, type TaskIndex } from './rank.js';
import { selectStructured, standaloneName } from './structured.js';
import { createSuggestion, type Suggestion } from './suggestion.js';

export interface SemanticEvidence {
  semanticRank: number;
  lexicalRank?: number;
  translationRank?: number;
  matchLine?: number;
  passageLine?: number;
}

export interface SemanticOptions extends Omit<ContextOptions, 'mode'> {
  /** Candidate JS/TS identifiers in decreasing order of confidence. */
  symbols?: string[];
  /** English rendering supplied by the caller. */
  translation?: string;
  /** Load the optional vector encoder for hybrid ranking. */
  vectors?: boolean;
}
export const symbolPattern = /^(?=.{1,80}$)#?[a-zA-Z_$][a-zA-Z0-9_$]*$/;

function privateNames(text: string) {
  return text.normalize('NFKC').match(/#[a-zA-Z_$][\w$]*/g) ?? [];
}

function length(vector: Float32Array) {
  const norm = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0));
  if (!Number.isFinite(norm) || !norm) throw new Error('Invalid embedding vector.');
  return norm;
}

async function similarity(task: string, embed: Embed, signal?: AbortSignal) {
  const query = await embed(`query: ${task.trim()}`);
  signal?.throwIfAborted();
  const norm = length(query);
  return async (passage: string) => {
    signal?.throwIfAborted();
    const vector = await embed(passage);
    signal?.throwIfAborted();
    if (vector.length !== query.length) throw new Error('Embedding vector dimension mismatch.');
    return vector.reduce((sum, x, i) => sum + x * query[i], 0) / (norm * length(vector));
  };
}

function lookUp(ranked: Candidate[]) {
  return new Map(ranked.map((candidate, i) => [candidate.path, { candidate, rank: i + 1 }]));
}

const peerKey = (path: string) =>
  path
    .replace(/^(tests?|src|source)\//, '')
    .replace(/\.(test|spec|test-d)\./, '.')
    .replace(/\/(?:index|test)\./, '/');

// Give a single matching implementation/test twin a lift. Don't propagate
// the bonus again or boost an ambiguous name shared by several files.
function boostPeers(ranked: PackCandidate[]) {
  for (const file of ranked.slice(0, 2)) {
    const key = peerKey(file.path);
    const others = ranked.filter(
      (f) => peerKey(f.path) === key && isSemanticTest(f.path) !== isSemanticTest(file.path),
    );
    if (others.length !== 1 || ranked.slice(0, 2).includes(others[0])) continue;
    others[0].score += 0.14;
    others[0].via = file.path;
  }
}

function exactAnchor(file: PackCandidate) {
  if (file.matches.length < 2) return;
  const { first, hits } = strongestMatch(file.content.split('\n'), file.matches);
  if (hits[first] >= 2) return first + 1;
}

// A bilingual description may have no lexical matches at all. Search the
// complete screened snapshot, then fuse ranks without mixing score scales.
export async function selectSemanticContext(
  input: RawFile[] | TaskIndex,
  options: SemanticOptions,
  count: (s: string) => number,
  signal?: AbortSignal,
  deps: { embed: Embed } = { embed: embedLocal },
) {
  signal?.throwIfAborted();
  const { task, limit = 8, symbols = [] } = options;
  if (
    !Array.isArray(symbols) ||
    symbols.length > 5 ||
    !symbols.every((name) => typeof name === 'string' && symbolPattern.test(name))
  ) {
    throw new Error('Provide at most five JS/TS identifiers, each 1–80 ASCII characters.');
  }
  if (
    options.translation !== undefined &&
    (typeof options.translation !== 'string' || !options.translation.trim() || options.translation.length > 2000)
  )
    throw new Error('Translation must contain 1–2000 characters.');
  if (options.vectors !== undefined && typeof options.vectors !== 'boolean')
    throw new Error('Expected a boolean vectors option.');
  const translation = options.translation?.trim();
  const source = symbols.length && Array.isArray(input) ? createTaskIndex(input) : input;
  const lexical = candidatesFor(source, { ...options, mode: 'linked' });
  const evidence: Record<string, SemanticEvidence> = {};
  const queries =
    symbols.length && !options.vectors ? (translation ? [task, translation] : [task]).map(queryTerms) : undefined;
  const lookup = createDefinitionLookup(source, limit, signal, (file) => parseDefinitions(file, !!queries));
  // Only complete inputs identify private methods. The 2000-character
  // lexical query may end in a prefix of a different method name.
  const requestedPrivate = privateNames(task);
  const trace = (query: string, symbol?: string, suggestion?: Suggestion) =>
    selectStructured(source, { ...options, task: query.slice(0, 2000), trace: true }, count, signal, 'surrounding', {
      lookup,
      fullTask: query,
      candidate: symbol,
      suggestion,
      requestedPrivate: symbol?.startsWith('#') ? [...requestedPrivate, symbol] : requestedPrivate,
    });
  const standalone = standaloneName(task);
  let baseline: ReturnType<typeof selectStructured> | undefined;
  if (
    standalone ||
    lexical.some((f) => f.line) ||
    requestedPrivate.length ||
    /[a-z\d][A-Z]|\b\w+_\w+|\w+\(|`\w+`/.test(task)
  ) {
    const direct = trace(task);
    const exact = await direct;
    if (exact.chosen.some((f) => (standalone ? f.symbol === standalone : f.line || f.symbol)))
      return { ...exact, strategy: 'trace' as const, evidence, translation: undefined, acceptedSymbol: undefined };
    if (!translation) baseline = direct;
  }
  function fallback() {
    const fullTask = translation ? `${translation} ${task}` : task;
    // Reuse parsed declarations but keep an independent private lookup
    // budget, even if an earlier guess has exhausted its own.
    baseline ??= selectStructured(
      source,
      { ...options, task: fullTask.slice(0, 2000).trim(), trace: true },
      count,
      signal,
      'surrounding',
      {
        fullTask,
        readDefinitions: lookup.readDefinitions,
        requestedPrivate: [...requestedPrivate, ...privateNames(translation ?? '')],
      },
    );
    return baseline;
  }
  // A model's guess is weaker than a pasted frame. Require an entire
  // syntax-checked declaration in the actual bundle, not just a name hit.
  const names = new Set(symbols);
  for (const alias of [false, true]) {
    for (const name of names) {
      signal?.throwIfAborted();
      if (alias && (name.startsWith('#') || !(await lookup.findPrivate(name)))) continue;
      const actual = alias ? `#${name}` : name;
      const query = `\`${actual}\` ${task}`;
      const suggestion = queries && createSuggestion(actual, queries);
      const candidate = await trace(query, actual, suggestion);
      if (candidate.chosen.some((file) => file.symbol === actual)) {
        if (suggestion && !suggestion.accepts(candidate.chosen, candidate.links, (await fallback()).chosen)) continue;
        return { ...candidate, strategy: 'trace' as const, evidence, translation: undefined, acceptedSymbol: name };
      }
    }
  }
  if (!options.vectors) {
    const result = await fallback();
    return { ...result, strategy: 'trace' as const, evidence, translation, acceptedSymbol: undefined };
  }
  const files = Array.isArray(source) ? source : source.snapshot();
  signal?.throwIfAborted();
  const base = {
    strategy: 'semantic' as const,
    evidence,
    links: [],
    definitionLines: {},
    translation,
    acceptedSymbol: undefined,
  };
  if (!files.length) return { ...base, ...packCandidates([], options, count) };
  const score = await similarity(translation || task, deps.embed, signal);
  const dense: { file: RawFile; score: number }[] = [];
  for (const file of files) dense.push({ file, score: await score(filePassage(file)) });
  dense.sort((a, b) => b.score - a.score || (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0));
  const words = lookUp(lexical);
  const translated = lookUp(
    translation ? candidatesFor(source, { ...options, task: translation, mode: 'linked' }) : [],
  );
  const fused = dense
    .map(({ file }, i) => {
      const match = words.get(file.path);
      const hint = translated.get(file.path);
      const candidate: PackCandidate = {
        ...file,
        matches: [...new Set([...(match?.candidate.matches ?? []), ...(hint?.candidate.matches ?? [])])],
        via: match?.candidate.via ?? hint?.candidate.via,
        score:
          1 / (5 + i) + (match ? (translation ? 1.35 : 1) / (4 + match.rank) : 0) + (hint ? 0.72 / (4 + hint.rank) : 0),
      };
      return { candidate, semanticRank: i + 1, lexicalRank: match?.rank, translationRank: hint?.rank };
    })
    .sort((a, b) => b.candidate.score - a.candidate.score);
  boostPeers(fused.map((r) => r.candidate));
  fused.sort((a, b) => b.candidate.score - a.candidate.score);
  const matchLines = new Map<string, number>();
  for (const { candidate } of fused.slice(0, limit)) {
    const line = exactAnchor(candidate);
    if (line) {
      matchLines.set(candidate.path, line);
      continue;
    }
    let best = -Infinity;
    for (const win of windows(candidate)) {
      const value = await score(win.text);
      if (value > best) {
        best = value;
        candidate.passageLine = win.line;
      }
    }
  }
  const result = packCandidates(
    fused.map((r) => r.candidate),
    options,
    count,
    'surrounding',
  );
  const selected = new Set(result.chosen.map((f) => f.path));
  for (const { candidate, semanticRank, lexicalRank, translationRank } of fused) {
    if (selected.has(candidate.path))
      evidence[candidate.path] = {
        semanticRank,
        lexicalRank,
        translationRank,
        matchLine: matchLines.get(candidate.path),
        passageLine: candidate.passageLine,
      };
  }
  return { ...base, ...result };
}
