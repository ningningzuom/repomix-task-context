import { beforeAll, describe, expect, it } from 'vitest';
import { createCounter } from '../../../src/core/taskContext/bundle.js';
import { createTaskIndex } from '../../../src/core/taskContext/rank.js';
import * as selection from '../../../src/core/taskContext/semantic.js';
import { selectStructuredContext } from '../../../src/core/taskContext/structured.js';

const task = '怎么重新拿回我的账号？';
const recovery = {
  path: 'auth/recoverAccess.ts',
  content: '// Send an account recovery email.\nexport function recoverAccess() { return true }',
};
const other = { path: 'auth/display.ts', content: '// Theme for a dashboard\nexport function switchTheme() {}' };
const embed = async (text: string) => Float32Array.from(text.includes(task) || /recover/i.test(text) ? [1, 0] : [0, 1]);
let count: (text: string) => number;
beforeAll(async () => {
  count = await createCounter();
});
describe('semantic task selection', () => {
  it('ignores unconfirmed guesses, prioritizes explicit frames and rejects paths or excessive lists', async () => {
    const files = [recovery, other];
    const run = (symbols: string[], query = task) =>
      selection.selectSemanticContext(files, { task: query, budget: 512, symbols }, count, undefined, { embed });
    expect(await run(['missing', 'missing'])).toEqual(await run([]));
    const frame = await run(['recoverAccess'], 'auth/display.ts:2');
    expect(frame.acceptedSymbol).toBeUndefined();
    expect(frame.chosen[0].line).toBe(2);
    for (const names of [['../escape.js:5'], ['x'.repeat(81)], Array(6).fill('item')])
      await expect(run(names)).rejects.toThrow(/identifiers/);
  });
  it('traces the first suggested name with a full declaration and returns a single budgeted bundle', async () => {
    const files = [{ ...other, content: `// example: missingName()\n${other.content}` }, recovery];
    const symbols = ['missingName', 'recoverAccess', 'switchTheme'];
    const options = { vectors: true, task, budget: 512, symbols };
    const offline = async () => {
      throw Error('unexpected inference');
    };
    const result = await selection.selectSemanticContext(files, options, count, undefined, {
      embed: offline,
    });
    expect(result.acceptedSymbol).toBe('recoverAccess');
    expect(result.chosen.some((f) => f.symbol === 'recoverAccess')).toBe(true);
    expect(count(result.text)).toBeLessThanOrEqual(512);
    expect(result.text).toBe(
      (await selectStructuredContext(files, { task: `\`recoverAccess\` ${task}`, budget: 512, trace: true }, count))
        .text,
    );
  });
  it('can reuse one immutable lexical index for both the prompt and translation', async () => {
    const opts = { vectors: true, task, budget: 512, translation: 'recover account access' };
    const input = [{ ...other }, { ...recovery }];
    const index = createTaskIndex(input);
    const deps = { embed };
    const expected = await selection.selectSemanticContext(input, opts, count, undefined, deps);
    input[1].content = 'unrelated';
    expect(await selection.selectSemanticContext(index, opts, count, undefined, deps)).toEqual(expected);
  });
  it('uses translation for Chinese and keeps diagnostics out of the code bundle', async () => {
    const queries: string[] = [];
    const hint = 'how to recover account access by email';
    const result = await selection.selectSemanticContext(
      [other, recovery],
      { vectors: true, task, budget: 512, translation: hint },
      count,
      undefined,
      {
        embed: async (text) => {
          if (text.startsWith('query:')) queries.push(text);
          return embed(text);
        },
      },
    );
    expect(queries).toEqual([`query: ${hint}`]);
    expect(result.translation).toEqual(hint);
    expect(result.evidence[recovery.path].translationRank).toBe(1);
    expect(result.text).not.toContain(hint);
    const english = await selection.selectSemanticContext(
      [recovery],
      { vectors: true, task: hint, budget: 512 },
      count,
      undefined,
      {
        embed,
      },
    );
    expect(english.translation).toBeUndefined();
  });
  it('uses caller translation without model inference by default', async () => {
    const opts = { task, budget: 512, translation: 'recover account access' };
    const result = await selection.selectSemanticContext([other, recovery], opts, count, undefined, {
      embed: async () => {
        throw Error('unexpected inference');
      },
    });
    expect(result.chosen[0].path).toBe(recovery.path);
    expect(result.translation).toBe(opts.translation);
    for (const translation of ['  ', 'a'.repeat(2001)])
      await expect(selection.selectSemanticContext([other], { ...opts, translation }, count)).rejects.toThrow(
        /translation/i,
      );
  });
  it('rejects mismatched dimensions and handles empty snapshots without a model', async () => {
    const options = { vectors: true, task, budget: 512 };
    const result = await selection.selectSemanticContext([], options, count);
    expect(result.text).toBe('');
    await expect(
      selection.selectSemanticContext([recovery], options, count, undefined, {
        embed: async (text) => (text.startsWith('query:') ? Float32Array.of(1, 0) : Float32Array.of(1)),
      }),
    ).rejects.toThrow(/dimension/);
  });
  it('finds an implementation without shared terms and exposes the ranking evidence separately', async () => {
    const files = [other, recovery],
      opts = { vectors: true, task, budget: 256, limit: 1 };
    expect((await selectStructuredContext(files, opts, count)).chosen).toHaveLength(0);
    const result = await selection.selectSemanticContext(files, opts, count, undefined, { embed });
    expect(result.chosen.map((f) => f.path)).toEqual([recovery.path]);
    expect(result.evidence[recovery.path]).toMatchObject({ semanticRank: 1 });
    expect(result.text).toBe(JSON.stringify(result.chosen));
    expect(count(result.text)).toBe(result.tokens);
    expect(result.tokens).toBeLessThanOrEqual(256);
  });
  it('centers a long module on its matching passage instead of the file header', async () => {
    const file = {
      path: 'service.ts',
      content: `${'// manage navigation\n'.repeat(90) + recovery.content}\n${'// update display settings\n'.repeat(90)}`,
    };
    const result = await selection.selectSemanticContext(
      [file],
      { vectors: true, task, budget: 160 },
      count,
      undefined,
      { embed },
    );
    expect(result.chosen[0].code).toContain('function recoverAccess');
    expect(result.chosen[0].start).toBeGreaterThan(1);
    expect(result.tokens).toBeLessThanOrEqual(160);
  });
  it('keeps a pasted frame or a known explicit symbol authoritative even when inference is unavailable', async () => {
    const files = [recovery, other];
    for (const query of ['recoverAccess', 'why does switchTheme() throw?', 'auth/display.ts:2']) {
      const options = { task: query, budget: 384 };
      const exact = await selectStructuredContext(files, { ...options, trace: true }, count);
      const result = await selection.selectSemanticContext(files, options, count, undefined, {
        embed: async () => {
          throw Error('offline');
        },
      });
      expect(result.text).toEqual(exact.text);
      expect(result.strategy).toBe('trace');
    }
  });
  it('checks inputs, respects cancellation, and rejects invalid model vectors', async () => {
    const run = (budget: number, signal?: AbortSignal) =>
      selection.selectSemanticContext([recovery], { vectors: true, task, budget }, count, signal, {
        embed: async () => Float32Array.of(Number.NaN),
      });
    await expect(run(0)).rejects.toThrow(/Budget/);
    await expect(run(200, AbortSignal.abort())).rejects.toThrow();
    await expect(run(200)).rejects.toThrow(/vector/i);
  });
  it('breaks ties by path and honors serialized limits even for tiny budgets', async () => {
    const files = [
      { ...recovery, path: 'b.ts' },
      { ...recovery, path: 'a.ts' },
    ];
    for (const budget of [1, 64, 128, 4096]) {
      const opts = { vectors: true, task, budget, limit: 1 };
      const a = await selection.selectSemanticContext(files, opts, count, undefined, { embed });
      const b = await selection.selectSemanticContext([...files].reverse(), opts, count, undefined, { embed });
      expect(a.text).toBe(b.text);
      expect(a.tokens).toBeLessThanOrEqual(budget);
      if (budget > 100) expect(a.chosen[0].path).toBe('a.ts');
    }
  });
  it('keeps strong lexical hits and centers on matching text when dense retrieval favors a distractor', async () => {
    const active = {
      path: 'payments.ts',
      content: `${'// recover account\n'.repeat(90)}export const problem = "charge declined";\n${'// receipt\n'.repeat(80)}`,
    };
    const files = [
      active,
      ...Array.from({ length: 40 }, (_, i) => ({ path: `auth/recover${i}.ts`, content: '// recover account' })),
    ];
    const query = { vectors: true, task: 'charge declined 怎么办', budget: 512, limit: 3 };
    const model = async (text: string) =>
      Float32Array.from(text.startsWith('query:') || text.includes('auth') ? [1, 0] : [0, 1]);
    const result = await selection.selectSemanticContext(files, query, count, undefined, { embed: model });
    expect(result.chosen.find((f) => f.path === active.path)?.code).toContain('charge declined');
    expect(result.evidence[active.path].matchLine).toBe(91);
    expect(result.evidence[active.path].passageLine).toBeUndefined();
    expect(result.chosen.some((f) => f.path.startsWith('auth/'))).toBe(true);
  });
  it('can carry the test that belongs to a pure semantic hit without any shared query terms', async () => {
    const test = { path: 'tests/auth/recoverAccess.test.ts', content: 'it("sends a link",()=>{})' };
    const query = { vectors: true, task, budget: 512, limit: 3 };
    const model = async (text: string) =>
      Float32Array.from(text.startsWith('query:') || text.includes('Send an account') ? [1, 0] : [0, 1]);
    const result = await selection.selectSemanticContext(
      [recovery, test, ...['a.ts', 'b.ts', 'c.ts'].map((path) => ({ ...other, path }))],
      query,
      count,
      undefined,
      { embed: model },
    );
    expect(result.chosen.map((f) => f.path)).toContain(test.path);
  });
});
