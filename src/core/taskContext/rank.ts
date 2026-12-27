import path from 'node:path';
import type { RawFile } from '../file/fileTypes.js';

export type SearchMode = 'keyword' | 'bm25' | 'linked';
export interface Candidate extends RawFile {
  score: number;
  matches: string[];
  via?: string;
  line?: number;
}

const stop = new Set(
  'a an the to for is in on or with be and of not from are does it when as this after can should how fix bug please using by'.split(
    ' ',
  ),
);

// Small, explicit hints for Chinese queries against English identifiers. Pass
// unfamiliar API names verbatim. This is deliberately not machine translation.
const hints: Record<string, string> = {
  登录: 'login auth',
  用户: 'user',
  认证: 'auth',
  刷新: 'refresh',
  存储: 'storage',
  缓存: 'cache',
  路由: 'router route',
  令牌: 'token',
  分包: 'split output',
  拆分: 'split',
  目录: 'directory',
  文件: 'file',
  路径: 'path',
  忽略: 'ignore',
  配置: 'config',
  测试: 'test',
  搜索: 'search',
  正则: 'regex',
  匹配: 'match',
  注释: 'comment',
  阈值: 'threshold',
  输出: 'output',
  输入: 'input',
  分支: 'branch',
  提交: 'commit',
  报错: 'error',
  静默: 'quiet',
  超限: 'exceeds limit',
  日志: 'log',
  读取: 'read',
  权限: 'permission',
  编码: 'encoding',
  压缩: 'compress',
  超时: 'timeout',
  换行: 'newline',
};

export function terms(text: string): string[] {
  const parts =
    text
      .normalize('NFKC')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .match(/[a-z0-9]+|\p{Script=Han}+/gu) ?? [];
  const words: string[] = [];
  for (const part of parts) {
    if (/\p{Script=Han}/u.test(part)) {
      const chars = Array.from(part);
      for (let i = 1; i < chars.length; i++) words.push(chars[i - 1] + chars[i]);
    } else if (part.length > 1 && !stop.has(part)) {
      words.push(part.length > 4 && part.endsWith('s') && !part.endsWith('ss') ? part.slice(0, -1) : part);
    }
  }
  return words;
}

export function strongestMatch(lines: string[], matches: string[]) {
  const wanted = new Set(matches);
  const hits = lines.map((line) => new Set(terms(line).filter((t) => wanted.has(t))).size);
  let first = 0;
  for (let i = 1; i < hits.length; i++) if (hits[i] > hits[first]) first = i;
  return { first, hits, wanted };
}

export function queryTerms(task: string) {
  const words = new Set(terms(task));
  for (const [key, expansion] of Object.entries(hints)) {
    if (task.includes(key)) for (const word of terms(expansion)) words.add(word);
  }
  return [...words].slice(0, 64);
}

const order = (a: Candidate, b: Candidate) => b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

interface Doc {
  file: RawFile;
  length: number;
  names: Set<string>;
  counts: Map<string, number>;
  peerKey: string;
  links: Set<number>;
}

// Store static facts once for a fixed snapshot. One-shot requests retain
// counts only for query words, never an index of every token in the workspace.
function buildDocuments(files: RawFile[], filter?: Set<string>): Doc[] {
  return files.map(({ path, content }) => {
    const body = terms(content),
      counts = new Map<string, number>();
    for (const word of body) if (!filter || filter.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
    const names = new Set(terms(path));
    const peerKey = path.replace(/^(tests?|src)\//, '').replace(/\.(test|spec)\./, '.');
    return { file: { path, content }, length: body.length, names, counts, peerKey, links: new Set<number>() };
  });
}

function buildLinks(docs: Doc[]) {
  const byPath = new Map(docs.map(({ file }, i) => [file.path, i]));
  const peers = new Map<string, number>();
  function connect(a: number, b?: number) {
    if (b === undefined || a === b) return;
    docs[a].links.add(b);
    docs[b].links.add(a);
  }
  for (const [i, { file, peerKey }] of docs.entries()) {
    if (peers.has(peerKey)) connect(i, peers.get(peerKey));
    else peers.set(peerKey, i);
    for (const match of file.content.matchAll(/(?:\bfrom\s+|\bimport\s*|\brequire\s*\(\s*)['"](\.[^'"\r\n]+)['"]/g)) {
      const ref = path.posix.join(path.posix.dirname(file.path), match[1]);
      const stem = ref.replace(/\.[cm]?jsx?$/, '');
      connect(
        i,
        byPath.get(ref) ??
          byPath.get(`${stem}.ts`) ??
          byPath.get(`${stem}.tsx`) ??
          byPath.get(`${stem}.js`) ??
          byPath.get(`${stem}/index.ts`),
      );
    }
  }
}

// Only one hop from unmodified scores. Test twins are specific even for
// heavily imported modules; unrelated consumers share a smaller bonus.
function boostNeighbors(docs: Doc[], candidates: Candidate[]) {
  const seeds = candidates
    .map((file, i) => ({ file, i }))
    .filter(({ file }) => file.score > 0)
    .sort((a, b) => order(a.file, b.file))
    .slice(0, 6);
  const best = new Map<number, { score: number; via: string }>();
  for (const [position, { file, i }] of seeds.entries()) {
    const { links, peerKey } = docs[i];
    for (const j of links) {
      const other = candidates[j];
      const peer = position < 2 && peerKey === docs[j].peerKey && other.matches.length * 2 >= file.matches.length;
      const score = (file.score * 0.42) / (peer ? 1 : Math.sqrt(links.size));
      if (score > (best.get(j)?.score ?? 0)) best.set(j, { score, via: file.path });
    }
  }
  for (const [i, boost] of best) {
    candidates[i].score += boost.score;
    candidates[i].via = boost.via;
  }
}

// Resolve pasted stack frames against already screened paths. Prefer the
// longest matching suffix, and never guess between duplicate basenames.
function prioritizeFrame(candidates: Candidate[], task: string) {
  const frames = task.replaceAll('\\', '/').matchAll(/([^\s():'"]+\.[\w]+):([1-9]\d{0,7})(?::\d+)?\b/g);
  for (const [, requested, number] of frames) {
    const relative = requested.replace(/^\.\//, '');
    const suffix = `/${relative}`;
    const matches = candidates.filter((f) => f.path === relative || f.path.endsWith(suffix));
    // An explicit relative path can disambiguate a nested copy. For absolute
    // frames prefer the most specific full path from the snapshot.
    let hit = relative.includes('/') ? matches.find((f) => f.path === relative) : undefined;
    if (!hit && matches.length === 1) hit = matches[0];
    if (!hit && !matches.length) {
      for (const file of candidates) {
        if (suffix.endsWith(`/${file.path}`) && (!hit || file.path.length > hit.path.length)) hit = file;
      }
    }
    if (!hit) continue;
    const line = Number(number);
    if (line > hit.content.split('\n').length) continue;
    hit.line = line;
    hit.score = candidates.reduce((peak, c) => Math.max(peak, c.score), 0) + 1;
    break;
  }
}

function rank(docs: Doc[], query: string[], mode: SearchMode, task: string): Candidate[] {
  if (!query.length || !docs.length) return [];
  const df = new Map<string, number>();
  let total = 0;
  const candidates: Candidate[] = docs.map(({ file, names, counts, length }) => {
    total += length;
    const matches = query.filter((term) => counts.has(term) || names.has(term));
    for (const term of matches) df.set(term, (df.get(term) ?? 0) + 1);
    return { ...file, matches, score: 0 };
  });
  const avg = total / docs.length || 1;
  for (const [i, candidate] of candidates.entries()) {
    const { length, names, counts } = docs[i];
    for (const term of candidate.matches) {
      const n = counts.get(term) ?? 0;
      const idf = Math.log((docs.length + 1) / ((df.get(term) ?? 0) + 0.5));
      const bm25 = (2.2 * n) / (n + 1.2 * (0.25 + (0.75 * length) / avg));
      candidate.score += mode === 'keyword' ? 1 : 1 + idf * (bm25 + (names.has(term) ? 1.2 : 0));
    }
  }
  if (mode === 'linked') {
    boostNeighbors(docs, candidates);
    if (task.includes(':')) prioritizeFrame(candidates, task);
  }
  return candidates.filter((f) => f.score > 0).sort(order);
}

export function createTaskIndex(files: RawFile[]) {
  const docs = buildDocuments(files);
  buildLinks(docs);
  const byPath = new Map(docs.map(({ file }) => [file.path, file.content]));
  return {
    rank: (task: string, mode: SearchMode = 'linked') => rank(docs, queryTerms(task), mode, task),
    getSource: (path: string) => byPath.get(path),
    // Semantic search needs every screened file, including zero-keyword hits.
    snapshot: () => docs.map(({ file }) => ({ ...file })),
  };
}
export type TaskIndex = ReturnType<typeof createTaskIndex>;

export function rankFiles(files: RawFile[], task: string, mode: SearchMode = 'linked'): Candidate[] {
  const query = queryTerms(task);
  if (!query.length) return [];
  const docs = buildDocuments(files, new Set(query));
  if (mode === 'linked') buildLinks(docs);
  return rank(docs, query, mode, task);
}
