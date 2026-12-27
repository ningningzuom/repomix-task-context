import type { Excerpt, PackCandidate } from './bundle.js';
import type { Definition, Span } from './definitions.js';
import { strongestMatch, terms } from './rank.js';
import type { CallLink } from './trace.js';

// Clip the syntax node to the actual excerpt, including both column boundaries
// when two declarations share a single line. Tree-sitter positions are zero-based.
function* wordsIn(span: Span, lines: string[], offset = 0) {
  const first = Math.max(offset, span.start.row);
  const last = Math.min(offset + lines.length - 1, span.end.row);
  for (let row = first; row <= last; row++) {
    const start = row === span.start.row ? span.start.column : 0;
    const end = row === span.end.row ? span.end.column : undefined;
    yield* terms(lines[row - offset].slice(start, end));
  }
}

export interface Instance {
  file: PackCandidate;
  def: Definition;
}

// Preselect within the existing parse pool. Use complete local syntax here:
// tracing and packing every overload separately would multiply both budgets.
export function preferredInstances(instances: Instance[], queries: string[][]) {
  if (instances.length < 2) return instances;
  const union = queries.map(() => new Set<string>());
  const sources = new Map<PackCandidate, string[]>();
  const scored = instances.map((instance) => {
    const { file, def } = instance;
    const lines = sources.get(file) ?? file.content.split('\n');
    sources.set(file, lines);
    const words = new Set(def.span && wordsIn(def.span, lines));
    if (def.doc) for (const word of wordsIn(def.doc, lines)) words.add(word);
    const hits = queries.map((query, i) => {
      const matches = query.filter((word) => words.has(word));
      for (const word of matches) union[i].add(word);
      return matches.length;
    });
    return { instance, hits };
  });
  if (!union.some((set) => set.size)) return instances;
  // Every hit set is a subset of its own channel's union.
  const winners = scored.filter(({ hits }) => hits.every((count, i) => count === union[i].size));
  const retained = winners.length === 1 ? winners : scored.filter(({ hits }) => hits.some(Boolean));
  return retained.map(({ instance }) => instance);
}

function hasMatchingPair(chosen: Excerpt[], words: string[]) {
  if (words.length < 2) return false;
  for (const item of chosen) {
    for (const part of [item, item.related]) {
      if (!part) continue;
      const { first, hits } = strongestMatch(part.code.split('\n'), words);
      if (hits[first] >= 2) return true;
    }
  }
  return false;
}

// Keep request-local declaration metadata separate from all returned objects.
export function createSuggestion(name: string, queries: string[][]) {
  const roots = new Map<string, Definition>();
  const targets = new Map<string, Definition[]>();
  function capture(eligible: Set<PackCandidate>, ranked: PackCandidate[]) {
    for (const file of eligible) if (file.definition) roots.set(file.path, file.definition);
    for (const file of ranked) {
      if (file.definition) targets.set(file.path, [file.definition, ...(file.helpers ?? [])]);
    }
  }

  // Verify again after borrowing and clipping. The candidate must still occupy
  // the primary excerpt, even if a related range happens to contain its name.
  function accepts(chosen: Excerpt[], links: CallLink[], baseline: Excerpt[]) {
    const protectedQueries = queries.filter((query) => hasMatchingPair(baseline, query));
    if (!protectedQueries.every((query) => hasMatchingPair(chosen, query))) return false;
    const wanted = new Set(protectedQueries.flat());
    const reached = new Map<string, Definition[]>();
    function visit(item: Excerpt, def: Definition, root: boolean) {
      const definitions = reached.get(item.path) ?? [];
      definitions.push(def);
      reached.set(item.path, definitions);
      for (const part of [item, item.related]) {
        if (!part) continue;
        const lines = part.code.split('\n');
        for (const span of [def.span, root && def.doc]) {
          if (!span) continue;
          for (const word of wordsIn(span, lines, part.start - 1)) if (wanted.has(word)) return true;
        }
      }
      return false;
    }

    for (const item of chosen) {
      const root = roots.get(item.path);
      if (!root || item.symbol !== name || root.start < item.start || root.end > item.end) continue;
      if (!wanted.size || visit(item, root, true)) return true;
    }
    // Visible links are in breadth-first order and may include other roots.
    for (const link of links) {
      const from = reached.get(link.from);
      if (!from?.some((def) => def.name === link.caller && def.start <= link.line && link.line <= def.end)) continue;
      const item = chosen.find((file) => file.path === link.path);
      const target = targets
        .get(link.path)
        ?.find((d) => d.name === link.symbol && d.start === link.start && d.end === link.end);
      if (item && target && visit(item, target, false)) return true;
    }
    return false;
  }
  return { name, queries, capture, accepts };
}
export type Suggestion = ReturnType<typeof createSuggestion>;
