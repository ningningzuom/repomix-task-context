import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createCounter, selectContext } from '../../../src/core/taskContext/bundle.js';
import { loadSources } from '../../../src/core/taskContext/local.js';
import { rankFiles, terms } from '../../../src/core/taskContext/rank.js';

const sample = [
  { path: 'src/auth.ts', content: "import {check} from './guard.js';\nexport const refreshLogin = check;" },
  { path: 'src/guard.ts', content: 'export const check = () => true;' },
  { path: 'tests/auth.test.ts', content: 'expect(check()).toBe(true);' },
  { path: 'src/author.ts', content: 'const userName = "developer";' },
];

describe('task context', () => {
  let count: (s: string) => number;
  beforeAll(async () => {
    count = await createCounter();
  });
  it('matches camel case, punctuation and mixed scripts', () => {
    expect(terms('修复登录 OAuthCallback file_path a-b')).toEqual(
      expect.arrayContaining(['登录', 'auth', 'callback', 'file', 'path']),
    );
    expect(rankFiles(sample, '登录后刷新')[0].path).toBe('src/auth.ts');
    expect(rankFiles(sample, 'ｒｅｆｒｅｓｈ_login')[0].path).toBe('src/auth.ts');
    expect(rankFiles(sample, 'auth').some((f) => f.path === 'src/author.ts')).toBe(false);
  });
  it('adds one-hop dependencies and peer tests only in linked mode', () => {
    expect(rankFiles(sample, 'login', 'bm25')).toHaveLength(1);
    expect(rankFiles(sample, 'login').map((f) => f.path)).toEqual([
      'src/auth.ts',
      'src/guard.ts',
      'tests/auth.test.ts',
    ]);
  });
  it('breaks ties stably regardless of enumeration order', () => {
    const files = ['c.ts', 'b.ts', 'a.ts'].map((p) => ({ path: p, content: 'export const needle = 0;' }));
    expect(rankFiles(files, 'needle')).toEqual(rankFiles(files.reverse(), 'needle'));
    expect(rankFiles(files, 'needle')[0].path).toBe('a.ts');
  });
  it('measures serialized JSON including quotes and unicode at the boundary', () => {
    const files = [{ path: 'src/中文 🌿.ts', content: 'const needle = "a\\n";' }];
    const result = selectContext(files, { budget: 300, task: 'needle' }, count);
    expect(result.tokens).toBeGreaterThan(0);
    expect(result.tokens).toBe(count(result.text));
    expect(JSON.parse(result.text)[0].code).toBe(files[0].content);
    expect(selectContext(files, { budget: result.tokens, task: 'needle' }, count).text).toBe(result.text);
    expect(selectContext(files, { budget: result.tokens - 1, task: 'needle' }, count).chosen).toHaveLength(0);
  });
  it('returns real source ranges within a strict budget, skipping oversize lines', () => {
    const lines = Array.from({ length: 200 }, (_, i) => (i === 98 ? 'const needle = 1;' : 'const x = 20;'));
    const files = [
      { path: 'huge.ts', content: lines.join('\n') },
      { path: 'unusable.ts', content: 'needle '.repeat(5000) },
    ];
    const r = selectContext(files, { budget: 180, task: 'needle' }, count);
    expect(r.chosen).toHaveLength(1);
    const excerpt = r.chosen[0];
    expect(excerpt.code).toContain('needle');
    expect(excerpt.code).toBe(lines.slice(excerpt.start - 1, excerpt.end).join('\n'));
    expect(count(r.text)).toBeLessThanOrEqual(180);
  });
  it('never overruns even very small budgets or when combining files', () => {
    for (const budget of [1, 16, 40, 80, 95, 120, 160, 224, 500, 4096]) {
      const r = selectContext(sample, { budget, task: '登录' }, count);
      expect(count(r.text)).toBeLessThanOrEqual(budget);
      expect(new Set(r.chosen.map((f) => f.path)).size).toBe(r.chosen.length);
    }
  });
  it('does not invent matches for empty searches', () => {
    expect(selectContext(sample, { task: 'unrelated', budget: 512 }, count).chosen).toEqual([]);
    expect(() => selectContext([], { task: ' ', budget: 1 }, count)).toThrow();
    expect(() => selectContext(sample, { task: 'test', budget: 0 }, count)).toThrow();
  });
  it('uses default ignores and drops sources flagged by the scanner', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'context 测试 '));
    try {
      for (const name of ['allowed.ts', 'blocked.ts', 'ignored.ts', '.hidden.ts'])
        await writeFile(path.join(root, name), 'const hello=1;');
      await writeFile(path.join(root, '.gitignore'), 'ignored.ts\n');
      const { searchFiles } = await import('../../../src/core/file/fileSearch.js');
      const { collectFiles } = await import('../../../src/core/file/fileCollect.js');
      const files = await loadSources(root, undefined, {
        searchFiles,
        collectFiles,
        runSecurityCheck: async () => [{ filePath: 'blocked.ts', messages: [], type: 'file' }],
      });
      expect(files.map((f) => f.path)).toEqual(['allowed.ts']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
