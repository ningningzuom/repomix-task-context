import { beforeAll, describe, expect, it } from 'vitest';
import { createCounter } from '../../../src/core/taskContext/bundle.js';
import { createTaskIndex } from '../../../src/core/taskContext/rank.js';
import { selectSemanticContext } from '../../../src/core/taskContext/semantic.js';
import { selectStructuredContext } from '../../../src/core/taskContext/structured.js';

let count: (text: string) => number;
beforeAll(async () => {
  count = await createCounter();
});

const body = '  record(value);\n'.repeat(180);
const pad = '// many lines of padding\n'.repeat(250);
const entry = { path: 'impl.ts', content: `function postEvent() {\n${body}}` };
const donors = ['donor', 'other'].map((name) => ({ path: `${name}.ts`, content: `${pad}// beacon\n${pad}` }));
const tiny = { path: 'tiny.ts', content: '// beacon' };
const files = [entry, ...donors, tiny];
const options = { budget: 1600, limit: 4, task: 'postEvent beacon', trace: true };

describe('completing one verified declaration', () => {
  it.each(['postEvent beacon', 'impl.ts:4 beacon'])(
    'borrows proportionally from two large excerpts for %s',
    async (task) => {
      const opts = { ...options, task };
      // With the same roots and no callees, eager retains the initial surrounding pass.
      const initial = await selectStructuredContext(files, opts, count, undefined, 'eager');
      expect(initial.chosen[0].symbol).toBeUndefined();
      const result = await selectStructuredContext(files, opts, count);
      expect(result.chosen.map((f) => f.path)).toEqual(initial.chosen.map((f) => f.path));
      expect(result.chosen[0]).toMatchObject({ symbol: 'postEvent', start: 1, end: 182, code: entry.content });
      expect(result.chosen[0].line).toBe(initial.chosen[0].line);
      expect(result.definitionLines).toEqual({ 'impl.ts': 1 });
      expect(result.chosen[1]).toEqual(initial.chosen[1]);
      for (const i of [2, 3]) {
        const donor = result.chosen[i];
        expect(donor.start).toBeGreaterThan(initial.chosen[i].start);
        expect(donor.end).toBeLessThan(initial.chosen[i].end);
        expect(donor.code).toContain('// beacon');
        expect(count(JSON.stringify(donor))).toBeGreaterThanOrEqual(192);
      }
      expect(Math.abs(result.chosen[2].code.length - result.chosen[3].code.length)).toBeLessThan(50);
      expect(result.text).toBe(JSON.stringify(result.chosen));
      expect(result.tokens).toBe(count(result.text));
      expect(result.tokens).toBeLessThanOrEqual(opts.budget);
      expect(await selectStructuredContext(createTaskIndex(files), opts, count)).toEqual(result);
      const direct = await selectSemanticContext(files, { ...opts, symbols: ['record'] }, count);
      expect(direct.acceptedSymbol).toBeUndefined();
      expect(direct.text).toEqual(result.text);
    },
  );

  it('checks the complete private method after borrowing and records the original alias', async () => {
    const method = `#postEvent() {\n${body}}`;
    const source = [{ ...entry, content: `class Sender {\n${method}\n}` }, ...donors, tiny];
    const opts = { ...options, task: 'beacon missing', symbols: ['postEvent'] };
    const result = await selectSemanticContext(source, opts, count);
    expect(result.acceptedSymbol).toBe('postEvent');
    expect(result.chosen[0]).toMatchObject({ symbol: '#postEvent', code: method, start: 2, end: 183 });
    expect(result.definitionLines).toEqual({ 'impl.ts': 2 });
    expect(result.tokens).toBe(count(result.text));
    expect(result.tokens).toBeLessThanOrEqual(opts.budget);
    expect(await selectSemanticContext(createTaskIndex(source), opts, count)).toEqual(result);
  });

  it('keeps an earlier frame and a complete declaration while funding another definition', async () => {
    const frame = { path: 'frame.ts', content: `${pad}function inspect(){ return 42 }\n${pad}` };
    const source = [frame, { ...entry, content: entry.content.replace(body, '  record(value);\n'.repeat(120)) }];
    const opts = { ...options, task: 'frame.ts:251 postEvent', budget: 1000 };
    const result = await selectStructuredContext(source, opts, count);
    expect(result.chosen[0]).toMatchObject({ line: 251, symbol: 'inspect' });
    expect(result.chosen[0].code).toContain('function inspect()');
    expect(result.chosen[1]).toMatchObject({ symbol: 'postEvent', code: source[1].content });
    expect(result.definitionLines).toEqual({ 'frame.ts': 251, 'impl.ts': 1 });
  });

  it('preserves a complete split helper and call navigation', async () => {
    const wrapper = {
      path: 'wrapper.ts',
      content: `function routeEvent(){ helper() }\n${pad}function helper(){ return true }`,
    };
    const source = [wrapper, entry, ...donors];
    const opts = { ...options, task: 'routeEvent postEvent beacon' };
    const initial = await selectStructuredContext(source, opts, count, undefined, 'eager');
    const result = await selectStructuredContext(source, opts, count);
    const split = result.chosen.find((f) => f.path === wrapper.path);
    expect(split?.related?.code).toContain('function helper()');
    expect(split).toEqual(initial.chosen.find((f) => f.path === wrapper.path));
    expect(result.links).toEqual(initial.links);
    expect(result.links).toHaveLength(1);
    expect(result.chosen.find((f) => f.path === entry.path)?.symbol).toBe('postEvent');
  });

  it('does not borrow for a name inferred from the module or a promoted callee', async () => {
    const ordinary = { ...entry, path: 'post.ts', content: entry.content.replace('postEvent', 'post') };
    const caller = {
      path: 'sender.ts',
      content: "import {postEvent} from './impl';\nfunction sendEvent(){postEvent()}",
    };
    for (const [source, task] of [
      [[ordinary, ...donors, tiny], 'post beacon'],
      [[caller, { ...entry, content: `export ${entry.content}` }, ...donors], 'sendEvent beacon'],
    ] as const) {
      const opts = { ...options, task };
      const result = await selectStructuredContext([...source], opts, count);
      const partial = result.chosen.find((f) => f.code.includes('record(value)'));
      expect(partial).toBeDefined();
      expect(partial?.symbol).toBeUndefined();
      expect(result).toEqual(await selectStructuredContext([...source], opts, count, undefined, 'eager'));
    }
  });

  it('keeps a complete helper in the main range of a donor', async () => {
    const wrapper = {
      path: 'wrapper.ts',
      content: `function routeEvent() { helper() }\n${'// more details\n'.repeat(80)}function helper() {return true}`,
    };
    const target = { path: 'impl.ts', content: `function postEvent(){\n${' record(value);\n'.repeat(195)}}` };
    const source = [wrapper, target];
    const opts = { task: 'routeEvent postEvent', limit: 2, budget: 1100, trace: true };
    const initial = await selectStructuredContext(source, opts, count, undefined, 'eager');
    expect(initial.links).toHaveLength(1);
    expect(initial.chosen[0].code).toContain('function helper()');
    expect(await selectStructuredContext(source, opts, count)).toEqual(initial);
  });

  it('declines a replacement which would discard a helper from the target', async () => {
    const target = { ...entry, content: `function helper(){return true}\nfunction postEvent(){ helper();\n${body}}` };
    const source = [target, ...donors, tiny];
    const initial = await selectStructuredContext(source, options, count, undefined, 'eager');
    expect(initial.chosen[0].symbol).toBeUndefined();
    expect(initial.links).toHaveLength(1);
    expect(initial.chosen[0].code).toContain('function helper()');
    expect(await selectStructuredContext(source, options, count)).toEqual(initial);
  });

  it('skips measuring declarations far longer than the entire budget', async () => {
    const source = [{ path: 'impl.ts', content: `function updateCache() {\n${' record(value);\n'.repeat(6000)}}` }];
    const opts = { task: 'updateCache', budget: 256, limit: 1 };
    let longest = 0;
    const measured = await selectStructuredContext(source, opts, (text) => {
      longest = Math.max(longest, text.length);
      if (text.length > 5000) throw Error('oversize');
      return count(text);
    });
    expect(longest).toBeLessThanOrEqual(5000);
    expect(measured).toEqual(await selectStructuredContext(source, opts, count, undefined, 'eager'));
  });

  it('retains the original excerpts on optional counter failure without swallowing cancellation', async () => {
    const initial = await selectStructuredContext(files, options, count, undefined, 'eager');
    let attempts = 0;
    const failing = (error: Error) => (text: string) => {
      if (text.startsWith('[') && text.includes('"symbol":"postEvent"')) {
        attempts++;
        throw error;
      }
      return count(text);
    };
    expect(await selectStructuredContext(files, options, failing(Error('encoder error')))).toEqual(initial);
    expect(attempts).toBe(1);
    const aborted = new DOMException('stopped', 'AbortError');
    await expect(selectStructuredContext(files, options, failing(aborted))).rejects.toBe(aborted);
    const controller = new AbortController();
    await expect(
      selectStructuredContext(
        files,
        options,
        (text) => {
          if (text.startsWith('[') && text.includes('"symbol":"postEvent"')) {
            controller.abort(Error('cancelled'));
            throw Error('encoder stopped');
          }
          return count(text);
        },
        controller.signal,
      ),
    ).rejects.toThrow('cancelled');
  });

  it('leaves the first pass intact if the first incomplete definition is too large', async () => {
    const huge = { path: 'huge.ts', content: `function oversize() {\n${body}${body}}` };
    const source = [huge, entry, ...donors];
    const opts = { ...options, task: 'huge.ts:5 postEvent beacon' };
    const initial = await selectStructuredContext(source, opts, count, undefined, 'eager');
    expect(initial.chosen[0].line).toBe(5);
    expect(initial.chosen[1].symbol).toBeUndefined();
    expect(await selectStructuredContext(source, opts, count)).toEqual(initial);
  });

  it('accounts for array punctuation exactly at the donor reserve', async () => {
    const source = [entry, donors[0]];
    const opts = { ...options, budget: 1133 };
    const exact = await selectStructuredContext(source, opts, count);
    expect(exact.chosen[0].code).toBe(entry.content);
    expect(exact.chosen[0].symbol).toBe('postEvent');
    expect(count(JSON.stringify(exact.chosen[1]))).toBe(192);
    expect(exact.tokens).toBe(count(JSON.stringify(exact.chosen)));
    expect(exact.tokens).toBe(opts.budget);
    const tight = { ...opts, budget: exact.tokens - 1 };
    const initial = await selectStructuredContext(source, tight, count, undefined, 'eager');
    expect(initial.chosen[0].symbol).toBeUndefined();
    expect(await selectStructuredContext(source, tight, count)).toEqual(initial);
  });

  it('still rejects a completed guess when the final bundle loses a strong line', async () => {
    const source = [{ ...entry, content: `${entry.content}\n${pad}// beacon missing` }, ...donors, tiny];
    const opts = { ...options, task: 'beacon missing' };
    const baseline = await selectSemanticContext(source, opts, count);
    expect(baseline.text).toContain('// beacon missing');
    const query = { ...opts, task: '`postEvent` beacon missing' };
    const initial = await selectStructuredContext(source, query, count, undefined, 'eager');
    expect(initial.chosen[0].symbol).toBeUndefined();
    const complete = await selectStructuredContext(source, query, count);
    expect(complete.chosen[0].symbol).toBe('postEvent');
    expect(complete.text).not.toContain('// beacon missing');
    const result = await selectSemanticContext(source, { ...opts, symbols: ['postEvent'] }, count);
    expect(result).toEqual(baseline);
  });
});
