import type { RawFile } from '../file/fileTypes.js';
import { TokenCounter } from '../metrics/TokenCounter.js';
import { completeDeclaration, type Selection } from './borrow.js';
import type { Definition } from './definitions.js';
import { type Candidate, rankFiles, type SearchMode, strongestMatch, type TaskIndex, terms } from './rank.js';

export interface ContextOptions {
  task: string;
  budget: number;
  mode?: SearchMode;
  limit?: number;
}
interface SourceRange {
  start: number;
  end: number;
  code: string;
}
export interface Excerpt extends SourceRange {
  path: string;
  symbol?: string;
  line?: number;
  related?: SourceRange;
  lines: number;
  matches: string[];
  via?: string;
}

export interface PackCandidate extends Candidate {
  definition?: Definition;
  helpers?: Definition[];
  passageLine?: number;
}

type Count = (text: string) => number;

// Only a failure from the counter itself is recoverable in the optional pass.
const optionalCountFailed = new Error('Optional token count failed');
function optionalCounter(count: Count): Count {
  return (value) => {
    try {
      return count(value);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      throw optionalCountFailed;
    }
  };
}

export async function createCounter(): Promise<Count> {
  const encoder = new TokenCounter('o200k_base');
  await encoder.init();
  return (text) => {
    const n = encoder.countTokens(text);
    // The upstream counter returns zero on an encoding error.
    if (text && n <= 0) throw new Error('Unable to measure context. No code returned.');
    return n;
  };
}

// A long module can mention an option in its declaration and much later in
// its implementation. Keep both places when there is independent evidence.
function anchors(lines: string[], matches: string[]) {
  const { first, hits, wanted } = strongestMatch(lines, matches);
  let second = -1,
    best = 0;
  if (hits[first] >= 3) {
    const peakTerms = new Set(terms(lines[first]));
    for (const [i, n] of hits.entries()) {
      if (Math.abs(i - first) < 36 || n < 2 || n * 2 < hits[first]) continue;
      if (n < hits[first] && !terms(lines[i]).some((term) => wanted.has(term) && !peakTerms.has(term))) continue;
      const nearby = hits.slice(Math.max(0, i - 3), i + 4).reduce((sum, h) => sum + h, 0);
      const score = n + Math.min(nearby, 10) / 10;
      if (score > best) {
        best = score;
        second = i;
      }
    }
  }
  return { first, second };
}

function excerpt(file: PackCandidate, allowance: number, count: Count, surrounding = false) {
  const lines = file.content.split('\n');
  const range = (at: number, length: number): SourceRange => {
    const start = Math.max(0, Math.min(lines.length - length, at - Math.floor(length / 2)));
    return { start: start + 1, end: start + length, code: lines.slice(start, start + length).join('\n') };
  };
  const make = (primary: SourceRange, related?: SourceRange): Excerpt => ({
    path: file.path,
    start: primary.start,
    end: primary.end,
    lines: lines.length,
    matches: file.matches.slice(0, 8),
    via: file.via,
    line: file.line,
    ...(file.definition && primary.start <= file.definition.start && primary.end >= file.definition.end
      ? { symbol: file.definition.name }
      : {}),
    code: primary.code,
    related,
  });
  const fits = (item: Excerpt) =>
    item.code.length + (item.related?.code.length ?? 0) <= allowance * 16 && count(JSON.stringify(item)) <= allowance;
  const whole = make(range(0, lines.length));
  if (fits(whole)) return { item: whole, anchor: file.line ?? file.definition?.start ?? file.passageLine };
  const def = file.definition;
  let complete: Excerpt | undefined;
  if (def) {
    const exact = (start: number, end: number) => ({ start, end, code: lines.slice(start - 1, end).join('\n') });
    const primary = exact(def.start, def.end);
    const full = make(primary);
    if (fits(full)) {
      complete = full;
      // Prefer a compact second excerpt over filling a long, irrelevant gap.
      const helpers = file.helpers ?? [];
      for (let n = helpers.length; n > 0; n--) {
        const group = helpers.slice(0, n);
        const start = Math.min(...group.map((d) => d.start)),
          end = Math.max(...group.map((d) => d.end));
        const together = make(exact(Math.min(def.start, start), Math.max(def.end, end)));
        if (fits(together)) {
          complete = together;
          break;
        }
        if (start > def.end + 1 || end < def.start - 1) {
          const split = make(primary, exact(start, end));
          if (fits(split)) return { item: split, anchor: def.start };
        }
      }
      if (!surrounding) return { item: complete, anchor: def.start };
    }
  }
  // A public function may be a thin wrapper around the next declaration.
  // Expand from its midpoint, keeping the full definition as a lower bound.
  const { first, second } = complete
    ? { first: Math.floor((complete.start + complete.end - 1) / 2), second: -1 }
    : file.line || file.passageLine
      ? { first: (file.line ?? file.passageLine ?? 1) - 1, second: -1 }
      : def
        ? { first: def.start - 1 + anchors(lines.slice(def.start - 1, def.end), file.matches).first, second: -1 }
        : anchors(lines, file.matches);
  function expand(both: boolean) {
    let low = complete ? complete.end - complete.start + 2 : 1,
      high = Math.min(lines.length, allowance * 2);
    let best: Excerpt | undefined = complete;
    while (low <= high) {
      const size = Math.floor((low + high) / 2);
      const a = range(first, size),
        b = both ? range(second, Math.ceil(size * 0.75)) : undefined;
      if (b && a.start <= b.end + 1 && b.start <= a.end + 1) {
        high = size - 1;
        continue;
      }
      const item = make(a, b);
      if (fits(item)) {
        best = item;
        low = size + 1;
      } else high = size - 1;
    }
    return best;
  }
  const one = expand(false);
  if (!one?.code.trim()) return;
  const anchor = first + 1;
  if (second < 0 || allowance < 384 || (one.start - 1 <= second && second < one.end)) return { item: one, anchor };
  const two = expand(true);
  if (two?.related && two.end - two.start >= 5 && two.related.end - two.related.start >= 4)
    return { item: two, anchor };
  return { item: one, anchor };
}

export function candidatesFor(files: RawFile[] | TaskIndex, options: ContextOptions) {
  const { task, budget, mode = 'linked', limit = 8 } = options;
  if (!task.trim() || task.length > 2000) throw new Error('Task must contain 1–2000 characters.');
  if (!Number.isInteger(budget) || budget < 1 || budget > 64000)
    throw new Error('Budget must be an integer from 1 to 64000.');
  if (!Number.isInteger(limit) || limit < 1 || limit > 30) throw new Error('Limit must be an integer from 1 to 30.');
  return Array.isArray(files) ? rankFiles(files, task, mode) : files.rank(task, mode);
}

export function selectContext(files: RawFile[] | TaskIndex, options: ContextOptions, count: Count) {
  return packCandidates(candidatesFor(files, options), options, count);
}

// Small files can donate unused quota even when they appear last. Reserve
// room for the other candidates before offering additional tokens to a file.
function allowances(ranked: PackCandidate[], limit: number, perFile: number, count: Count) {
  return ranked.slice(0, limit).map((file) => {
    if (file.content.length > perFile * 8) return perFile;
    const item = excerpt(file, perFile, count)?.item;
    return item ? Math.min(perFile, count(JSON.stringify(item)) + 2) : perFile;
  });
}

export function packCandidates(
  ranked: PackCandidate[],
  options: ContextOptions,
  count: Count,
  policy: 'fixed' | 'adaptive' | 'surrounding' = 'fixed',
  eligible?: Set<PackCandidate>,
) {
  const { budget, limit = 8 } = options;
  const chosen: Excerpt[] = [];
  const selections: Selection[] = [];
  let text = '',
    tokens = 0;
  const adaptive = policy !== 'fixed';
  // Reserve other files' original shares before allocating leftover space.
  const perFile = Math.max(192, Math.floor(budget / Math.min(ranked.length || 1, limit)));
  const quotas = adaptive ? allowances(ranked, limit, perFile, count) : [];
  for (const [i, file] of ranked.slice(0, limit * 4).entries()) {
    if (chosen.length >= limit || budget - tokens < 12) break;
    const reserve = quotas.slice(i + 1).reduce((sum, n) => sum + n, 0);
    const available = budget - tokens;
    const allowance = adaptive
      ? Math.min(available, Math.max(Math.min(perFile, quotas[i] ?? perFile), available - reserve))
      : Math.min(perFile, available);
    let selection = excerpt(file, allowance, count, policy === 'surrounding');
    if (!selection) continue;
    let next = JSON.stringify([...chosen, selection.item]);
    // JSON punctuation, source ranges and explanations count too.
    let size = count(next);
    if (size > budget) {
      // Refit against the serialized array. Token boundaries can cross
      // punctuation, so subtracting an estimated separator isn't sufficient.
      selection = excerpt(
        file,
        allowance,
        (piece) => count(chosen.length ? `${text.slice(0, -1)},${piece}]` : `[${piece}]`) - tokens,
        policy === 'surrounding',
      );
      if (!selection) continue;
      next = JSON.stringify([...chosen, selection.item]);
      size = count(next);
    }
    if (size > budget) continue;
    tokens = size;
    text = next;
    chosen.push(selection.item);
    if (eligible?.size) selections.push({ ...selection, file });
  }
  if (policy === 'surrounding' && eligible?.size) {
    // A counter can reject a larger input in this optional pass. Keep the
    // measured first pass, but propagate cancellation and unrelated errors.
    try {
      const revised = completeDeclaration(selections, eligible, budget, optionalCounter(count));
      if (revised) return { ...revised, candidates: ranked.length };
    } catch (error) {
      if (error !== optionalCountFailed) throw error;
    }
  }
  return { text, tokens, chosen, candidates: ranked.length };
}
