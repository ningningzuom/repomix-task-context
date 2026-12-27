// Keep summaries and historical reports free of source text, including
// optional ranges. Only explicitly listed metadata leaves this helper.
export function metadata({ path, start, end, lines, matches, via, line, related, symbol }) {
  return {
    path,
    start,
    end,
    lines,
    matches,
    via,
    line,
    symbol,
    related: related && { start: related.start, end: related.end },
  };
}

export function score(selected, targets) {
  let found = 0,
    localized = 0;
  for (const target of targets) {
    const file = selected.find((f) => f.path === target.path);
    if (!file) continue;
    found++;
    if ([file, file.related].some((part) => part && target.ranges.some(([a, b]) => a <= part.end && b >= part.start)))
      localized++;
  }
  return { found, localized };
}
