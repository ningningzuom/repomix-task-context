import type { RawFile } from '../file/fileTypes.js';

// Use human-facing docstrings, test descriptions and declaration names instead
// of spending most of the encoder window on imports or a license header.
const splitWords = (s: string) =>
  s
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_./\\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const title = (path: string) =>
  splitWords(
    path
      .replace(/\.[^.]+$/, '')
      .split('/')
      .slice(-3)
      .join('/'),
  );
function describe(lines: string[]) {
  const notes: string[] = [],
    names: string[] = [];
  for (const line of lines) {
    const s = line.trim().slice(0, 280);
    if (!s || /copyright|SPDX-License|@example|@param|@returns/i.test(s)) continue;
    const note =
      s.match(/^(?:\/\/+|\/\*+|\*+|#)\s*([^*/].*)/)?.[1] ??
      s.match(/^(?:it|describe|test)(?:\.\w+)?\s*\(\s*['"`]([^'"`]+)/)?.[1];
    if (note && note.length > 4 && notes.length < 12) notes.push(note);
    const name = s.match(
      /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|class|interface|type|const|def|fn|func)\s+([\w$]+)/,
    )?.[1];
    if (name && names.length < 12) names.push(name);
    if (notes.length >= 12 && names.length >= 12) break;
  }
  const identifiers = splitWords([...new Set(names)].join(' ')).slice(0, 105);
  const summary = splitWords(notes.join(' '));
  return `${identifiers} ${summary || splitWords(lines.slice(0, 10).join(' '))}`.trim().slice(0, 520);
}

export function filePassage(file: RawFile) {
  return `passage: ${title(file.path)}. ${describe(file.content.split('\n', 400))}`;
}

// Bound the extra inference cost for long files and always sample the tail.
export function windows(file: RawFile) {
  const lines = file.content.split('\n');
  const width = 24;
  if (lines.length <= width) return [];
  const count = Math.min(12, Math.ceil(lines.length / width));
  return Array.from({ length: count }, (_, i) => {
    const offset = Math.round((i * (lines.length - width)) / (count - 1));
    const slice = lines.slice(offset, offset + width);
    return { line: offset + Math.floor(width / 2) + 1, text: `passage: ${title(file.path)}. ${describe(slice)}` };
  });
}
