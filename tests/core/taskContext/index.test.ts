import { beforeAll, describe, expect, it } from 'vitest';
import { createCounter, selectContext } from '../../../src/core/taskContext/bundle.js';
import { createTaskIndex, rankFiles } from '../../../src/core/taskContext/rank.js';

const files = [
  { path: 'src/orders/report.ts', content: "import {format} from './format.js';\nexport const renderReport=format;" },
  { path: 'src/orders/format.ts', content: 'export const format = () => 1;' },
  { path: 'src/user/format.ts', content: 'export const format = () => 2;' },
  { path: 'tests/orders/report.test.ts', content: 'expect(renderReport()).toBe(1);' },
];
describe('task context snapshots and evidence', () => {
  let count: (s: string) => number;
  beforeAll(async () => {
    count = await createCounter();
  });
  it('prepares once and produces identical results to a fresh search across repeated queries and strategies', () => {
    const snapshot = createTaskIndex(files);
    for (const mode of ['linked', 'keyword', 'bm25', 'linked'] as const) {
      for (const task of ['render report', '格式化 format', 'unknown', 'format', 'orders/report.ts:2']) {
        const opts = { mode, task, budget: 1024 };
        expect(selectContext(snapshot, opts, count)).toEqual(selectContext(files, opts, count));
      }
    }
  });
  it('does not mutate shared input or carry ranking state to later queries', () => {
    const input = structuredClone(files);
    const index = createTaskIndex(input);
    const expected = rankFiles(input, 'render report');
    const result = index.rank('render report');
    input[0].content = 'something else';
    result[0].content = 'test';
    result[0].matches.length = 0;
    expect(index.rank('render report')).toEqual(expected);
  });
  it('keeps a Windows stack frame in view even when unrelated lines match more words', () => {
    const lines = Array.from({ length: 320 }, (_, i) =>
      i === 233 ? 'throw new Error();' : 'const unrelatedTask = 100;',
    );
    const index = createTaskIndex([...files, { path: 'core/util/file.ts', content: lines.join('\n') }]);
    const result = selectContext(
      index,
      { task: 'unrelated task at run (C:\\project\\core\\util\\file.ts:234:12)', budget: 1024 },
      count,
    );
    expect(result.chosen[0]).toMatchObject({ path: 'core/util/file.ts', line: 234 });
    expect(result.chosen[0].code).toContain('throw new Error();');
    expect(count(result.text)).toBeLessThanOrEqual(1024);
  });
  it('does not guess ambiguous or nonexistent positions or echo absolute paths', () => {
    const index = createTaskIndex(files);
    for (const frame of ['format.ts:1', 'report.ts:999', 'other/format.ts:1', 'report.ts:0']) {
      expect(index.rank(frame).some((f) => f.line !== undefined)).toBe(false);
    }
    const r = selectContext(index, { task: '/home/private/src/user/format.ts:1', budget: 1024 }, count);
    expect(r.text).not.toContain('/home/private');
    expect(r.chosen[0]).toMatchObject({ path: 'src/user/format.ts', line: 1 });
  });
  it('prefers an explicit path or the longest matching absolute path over a nested copy', () => {
    const path = 'src/orders/report.ts';
    const index = createTaskIndex([...files, { ...files[0], path: `copy/${path}` }]);
    for (const frame of [`${path}:2`, `./${path}:2`]) {
      expect(index.rank(frame)[0]).toMatchObject({ path, line: 2 });
    }
    expect(index.rank(`/repo/copy/${path}:2`)[0]).toMatchObject({ path: `copy/${path}`, line: 2 });
    expect(index.rank('orders/report.ts:2').some((f) => f.line)).toBe(false);
  });
  it('captures separated matches in a single budgeted result with exact, nonoverlapping lines', () => {
    const lines = Array.from({ length: 300 }, () => 'export const other = 0;');
    lines[22] = 'const parseUserRecord = true;';
    lines[250] = 'function validateUserRecord() {}';
    const index = createTaskIndex([{ path: 'data.ts', content: lines.join('\n') }]);
    const r = selectContext(index, { task: 'parse validate user record', budget: 512 }, count);
    expect(r.chosen).toHaveLength(1);
    const primary = r.chosen[0];
    const extra = primary.related;
    expect(extra).toBeDefined();
    if (!extra) throw new Error('missing second span');
    expect(primary.end).toBeLessThan(extra.start - 1);
    expect(primary.code).toContain('parseUserRecord');
    expect(extra.code).toContain('validateUserRecord');
    for (const part of [primary, extra]) expect(part.code).toBe(lines.slice(part.start - 1, part.end).join('\n'));
    expect(count(r.text)).toBe(r.tokens);
    expect(r.tokens).toBeLessThanOrEqual(512);
    expect(
      selectContext(index, { task: 'parse validate user record', budget: 160 }, count).chosen[0].related,
    ).toBeUndefined();
  });
});
