import { beforeAll, describe, expect, it } from 'vitest';
import { createCounter, selectContext } from '../../../src/core/taskContext/bundle.js';
import { createTaskIndex } from '../../../src/core/taskContext/rank.js';
import { selectStructuredContext } from '../../../src/core/taskContext/structured.js';

const distractors = Array.from({ length: 12 }, (_, i) => ({
  path: `src/negativeDays${i}.ts`,
  content: '// days to weeks negative zero truncation problem. daysToWeeks(3)'.repeat(3),
}));
const direct = {
  path: 'src/math/units.ts',
  content: 'export function daysToWeeks(n: number) {\n  return Math.trunc(n / 7);\n}',
};
const task = 'daysToWeeks negative zero truncation problem';
describe('structured task context', () => {
  let count: (input: string) => number;
  beforeAll(async () => {
    count = await createCounter();
  });
  it('finds an exact declaration even under an unrelated filename, ignoring comment decoys', async () => {
    const files = [...distractors, direct];
    const options = { task, budget: 512, limit: 2 };
    expect(selectContext(files, options, count).chosen.map((f) => f.path)).not.toContain(direct.path);
    const result = await selectStructuredContext(files, options, count);
    expect(result.chosen[0]).toMatchObject({ path: direct.path, symbol: 'daysToWeeks', code: direct.content });
    expect(await selectStructuredContext(createTaskIndex([...files].reverse()), options, count)).toEqual(result);
  });
  it('includes a complete method and avoids the earlier matching JSDoc example', async () => {
    const noise = Array.from({ length: 50 }, (_, i) => `  // notes ${i}${' abc'.repeat(12)}`);
    const method = ['  async rotateKey(x: string) {', '    return x.toUpperCase();', '  }'];
    const src = ['// rotateKey invalid input key failed', 'class User {', ...noise, ...method, ...noise, '}'];
    const result = await selectStructuredContext(
      [{ path: 'user.ts', content: src.join('\n') }],
      { task: 'rotateKey invalid input key failed', budget: 145 },
      count,
    );
    expect(result.chosen[0].symbol).toBe('rotateKey');
    expect(result.definitionLines).toEqual({ 'user.ts': src.indexOf(method[0]) + 1 });
    expect(result.text).toBe(JSON.stringify(result.chosen));
    expect(result.chosen[0].code).toContain(method.join('\n'));
    expect(result.chosen[0].code).not.toContain('failed');
  });
  it('keeps a short forwarding function with its nearby implementation when the full file is too long', async () => {
    const noise = '// long discussion outside the wrapper\n'.repeat(100);
    const wrapper = 'export function mapEach(data: number[]){\n  return inner(data);\n}';
    const inner = 'function inner(data: number[]){ return data.slice(); }';
    const file = { path: 'src/mapEach.ts', content: [noise, wrapper, inner, noise].join('\n') };
    const result = await selectStructuredContext([file], { task: 'mapEach empty input', budget: 220 }, count);
    expect(result.chosen[0].code).toContain(wrapper);
    expect(result.chosen[0].code).toContain(inner);
    expect(result.tokens).toBeLessThanOrEqual(220);
  });
  it('falls back to ordinary ranges when the parser is unavailable', async () => {
    const result = await selectStructuredContext([direct], { task, budget: 256 }, count, undefined, undefined, {
      readDefinitions: async () => {
        throw new Error('Unavailable WASM');
      },
    });
    expect(result.chosen[0].path).toBe(direct.path);
    expect(result.chosen[0].symbol).toBeUndefined();
    expect(result.definitionLines).toEqual({});
  });
  it('detects wrapped function declarations and exported arrow functions', async () => {
    for (const [path, content] of [
      ['src/wrap.js', 'var memoOnce = curry(function(fn) {return fn;});'],
      ['src/box.tsx', 'export const memoOnce = () => <p>ok</p>;'],
    ]) {
      const result = await selectStructuredContext([{ path, content }], { task: 'memoOnce', budget: 256 }, count);
      expect(result.chosen[0]).toMatchObject({ symbol: 'memoOnce', code: content });
    }
  });
  it('spends unused tokens on long files and respects the exact serialized cap', async () => {
    const files = [
      {
        path: 'src/data.ts',
        content: Array.from({ length: 160 }, (_, i) => `export const value${i} = needle;`).join('\n'),
      },
      { path: 'src/other.ts', content: '// needle' },
    ];
    for (const budget of [1, 64, 128, 384, 512, 1024]) {
      const options = { task: 'needle', budget };
      const result = await selectStructuredContext(files, options, count);
      expect(count(result.text)).toBe(result.tokens);
      expect(result.tokens).toBeLessThanOrEqual(budget);
      if (budget >= 512) {
        expect(result.chosen).toHaveLength(2);
        expect(result.tokens).toBeGreaterThan(selectContext(files, options, count).tokens);
      }
    }
  });
  it('honors a stack frame over a competing symbol and can recover from invalid syntax', async () => {
    const files = [direct, { path: 'bad.ts', content: 'export function broken(\n\nvalue = 3;' }];
    const result = await selectStructuredContext(files, { task: 'daysToWeeks at bad.ts:3', budget: 512 }, count);
    expect(result.chosen[0]).toMatchObject({ path: 'bad.ts', line: 3 });
    expect(result.chosen[0].code).toContain('value = 3;');
    expect(result.chosen[0].symbol).toBeUndefined();
  });
  it('rejects invalid budgets, stops when cancelled and supports plain text fallback', async () => {
    await expect(selectStructuredContext([], { task, budget: 0 }, count)).rejects.toThrow('Budget');
    await expect(
      selectStructuredContext([direct], { task, budget: 512 }, count, AbortSignal.abort()),
    ).rejects.toThrow();
    const files = [{ path: 'data.py', content: 'def daysToWeeks(days): return days//7' }];
    expect((await selectStructuredContext(files, { task, budget: 512 }, count)).chosen[0].code).toBe(files[0].content);
  });
});
