import type { Excerpt, PackCandidate } from './bundle.js';
import { strongestMatch } from './rank.js';

export interface Selection {
  file: PackCandidate;
  item: Excerpt;
  anchor?: number;
}

type Count = (text: string) => number;

function completeHelpers({ item, file }: Selection) {
  return (file.helpers ?? []).filter((h) => item.start <= h.start && item.end >= h.end);
}

// Only remove whole lines from the outer edges. Never relocate a donor to
// another part of the source or discard the related range to meet a quota.
function donor(selection: Selection, count: Count) {
  const { item, file, anchor } = selection;
  const size = count(JSON.stringify(item));
  if (size <= 192 || item.start === item.end) return;
  const lines = item.code.split('\n');
  const center = anchor ?? item.start + strongestMatch(lines, file.matches).first;
  const def = item.symbol ? file.definition : undefined;
  let left = Math.min(center, def?.start ?? center, item.line ?? center);
  let right = Math.max(center, def?.end ?? center, item.line ?? center);
  for (const helper of completeHelpers(selection)) {
    left = Math.min(left, helper.start);
    right = Math.max(right, helper.end);
  }
  if (left < item.start || right > item.end) return;
  // A pasted frame can point at whitespace. Protect the nearest code too.
  if (!lines.slice(left - item.start, right - item.start + 1).some((line) => line.trim())) {
    let nearest: number | undefined;
    for (const [i, line] of lines.entries()) {
      const at = item.start + i;
      if (line.trim() && (nearest === undefined || Math.abs(at - center) < Math.abs(nearest - center))) nearest = at;
    }
    if (nearest === undefined) return;
    left = Math.min(left, nearest);
    right = Math.max(right, nearest);
  }
  const minimum = right - left + 1;
  if (minimum === lines.length) return;
  const range = (length: number) => {
    const start = Math.max(
      item.start,
      right - length + 1,
      Math.min(left, item.end - length + 1, center - Math.floor(length / 2)),
    );
    const offset = start - item.start;
    return { ...item, start, end: start + length - 1, code: lines.slice(offset, offset + length).join('\n') };
  };
  // The protected range can itself exceed the reserve. Use the actual
  // whole-line fit at the reserve to estimate how much this donor can give.
  function fitRange(allowance: number) {
    let best = range(minimum);
    let low = minimum + 1,
      high = lines.length - 1;
    while (low <= high) {
      const length = Math.floor((low + high) / 2);
      const candidate = range(length);
      if (count(JSON.stringify(candidate)) <= allowance) {
        best = candidate;
        low = length + 1;
      } else high = length - 1;
    }
    return best;
  }
  const floor = fitRange(192);
  const capacity = size - count(JSON.stringify(floor));
  if (capacity <= 0) return;
  return { capacity, shrink: (share: number) => (size - share <= 192 ? floor : fitRange(size - share)) };
}

// Attempt a single replacement in first-pass priority order. Navigation and
// call visibility are computed by the caller only after the bundle is final.
export function completeDeclaration(
  selections: Selection[],
  eligible: Set<PackCandidate>,
  budget: number,
  count: Count,
) {
  const target = selections.find(({ file, item }) => eligible.has(file) && !item.symbol);
  const def = target?.file.definition;
  if (!target || !def) return;
  const { start, end, name } = def;
  if (completeHelpers(target).some((h) => h.start < start || h.end > end)) return;
  const { code: _partial, related, ...metadata } = target.item;
  if (metadata.line && (metadata.line < start || metadata.line > end)) return;
  const code = target.file.content
    .split('\n')
    .slice(start - 1, end)
    .join('\n');
  // Apply the same prefilter as the initial pass before invoking the encoder.
  if (code.length + (related?.code.length ?? 0) > budget * 16) return;
  const whole = { ...metadata, start, end, symbol: name, code, related };
  const chosen = selections.map((s) => (s === target ? whole : s.item));
  let text = JSON.stringify(chosen);
  let tokens = count(text);
  const deficit = tokens - budget;
  if (deficit > 0) {
    const donors = selections.map((s) => (s === target ? undefined : donor(s, count)));
    const available = donors.reduce((sum, d) => sum + (d?.capacity ?? 0), 0);
    if (deficit > available) return;
    // Round cumulative shares so a one-token deficit does not force
    // every donor to lose at least one line.
    let capacity = 0,
      allocated = 0;
    for (const [i, d] of donors.entries()) {
      if (!d) continue;
      capacity += d.capacity;
      const total = Math.round((deficit * capacity) / available);
      if (total > allocated) chosen[i] = d.shrink(total - allocated);
      allocated = total;
    }
    text = JSON.stringify(chosen);
    tokens = count(text);
  }
  if (tokens <= budget) return { chosen, text, tokens };
}
