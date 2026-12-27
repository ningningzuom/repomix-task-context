import { beforeAll, describe, expect, it } from 'vitest';
import { createCounter } from '../../../src/core/taskContext/bundle.js';
import { createTaskIndex } from '../../../src/core/taskContext/rank.js';
import { selectStructuredContext } from '../../../src/core/taskContext/structured.js';

const noise = '// unrelated content for a different problem\n'.repeat(90);
const root = {
  path: 'src/useTotal.ts',
  content: "import {adjust as fix} from './calc.js';\nexport function useTotal(n:number){return fix(n)}",
};
const calc = {
  path: 'src/calc.ts',
  content: `import last from './round';\n${noise}export function adjust(n:number){return last(n)}\n${noise}`,
};
const last = { path: 'src/round/index.ts', content: 'export default function normalize(n:number){return n || 0}' };
const decoys = Array.from({ length: 8 }, (_, i) => ({
  path: `src/notes${i}.ts`,
  content: '// useTotal zero error',
}));
const options = { task: 'useTotal zero error', budget: 800, limit: 3, trace: true };

describe('follow calls in a screened source snapshot', () => {
  let count: (input: string) => number;
  beforeAll(async () => {
    count = await createCounter();
  });
  it('includes two hops through an aliased relative import and a default export without keyword overlap', async () => {
    const files = [root, calc, last, ...decoys];
    const result = await selectStructuredContext(files, options, count);
    expect(result.chosen.map((f) => f.path)).toEqual([root.path, calc.path, last.path]);
    expect(result.chosen[1].code).toContain('return last(n)');
    expect(result.chosen[2]).toMatchObject({ via: calc.path, symbol: 'normalize' });
    expect(result.links).toMatchObject([
      {
        from: root.path,
        caller: 'useTotal',
        line: 2,
        path: calc.path,
        symbol: 'adjust',
        start: 92,
        kind: 'call',
        depth: 1,
      },
      { from: calc.path, caller: 'adjust', path: last.path, symbol: 'normalize', depth: 2 },
    ]);
    expect(await selectStructuredContext(createTaskIndex([...files].reverse()), options, count)).toEqual(result);
    expect(result.tokens).toBe(count(result.text));
    expect(result.tokens).toBeLessThanOrEqual(options.budget);
  });
  it('keeps both local functions passed to a dispatcher, even across a long gap', async () => {
    const entry = 'export function pairUp(...args: unknown[]) { return dispatch(first, args, lazy) }';
    const helpers = 'const first = (x:number)=>x;\n\nconst lazy = (x:number)=>()=>x+1;';
    const file = { path: 'pair.ts', content: [noise, entry, noise, helpers, noise].join('\n') };
    const result = await selectStructuredContext([file], { task: 'pairUp', budget: 240, trace: true }, count);
    expect(result.chosen[0].code).toContain(entry);
    expect(result.chosen[0].related?.code).toContain(helpers);
    expect(result.links.map((l) => [l.kind, l.symbol])).toEqual([
      ['argument', 'first'],
      ['argument', 'lazy'],
    ]);
    expect(result.tokens).toBeLessThanOrEqual(240);
  });
  it('respects shadowing, type-only imports, private declarations and missing or ambiguous modules', async () => {
    const file = {
      path: 'src/useTotal.ts',
      content: [
        "import { adjust as fix, hidden } from './calc.js';",
        "import type { notRuntime } from './calc.js';",
        "import { collide } from './ambiguous';",
        "import { remote } from 'some-package';",
        'export function useTotal(fix: () => number) {',
        ' // adjust(1)',
        " return fix() + hidden() + notRuntime() + collide() + remote() + obj.adjust() + 'adjust()';",
        '}',
      ].join('\n'),
    };
    const files = [
      file,
      { ...calc, content: `${calc.content}\nfunction hidden(){}\nexport function notRuntime(){}` },
      ...['ts', 'js'].map((ext) => ({ path: `src/ambiguous.${ext}`, content: 'export function collide(){}' })),
    ];
    const result = await selectStructuredContext(files, options, count);
    expect(result.links).toEqual([]);
    expect(result.text).toBe((await selectStructuredContext(files, { ...options, trace: false }, count)).text);
  });
  it('stops at cycles, respects the file cap, and only reports calls visible in the bundle', async () => {
    const cyclic = {
      ...calc,
      content: "import {useTotal} from './useTotal';\nexport function adjust(){return useTotal(0)}",
    };
    const files = [root, cyclic, ...decoys];
    const result = await selectStructuredContext(files, options, count);
    expect(result.links).toHaveLength(1);
    for (const budget of [1, 128, 255, 512]) {
      const limited = await selectStructuredContext(files, { ...options, budget, limit: 1 }, count);
      expect(limited.chosen.length).toBeLessThanOrEqual(1);
      expect(limited.links).toEqual([]);
      expect(limited.tokens).toBeLessThanOrEqual(budget);
      if (budget >= 255) expect(limited.chosen[0].path).toBe(root.path);
    }
  });
  it('preserves matching tests and named entry points ahead of second-hop dependencies', async () => {
    const test = { path: 'src/useTotal.spec.ts', content: '// useTotal zero error regression' };
    const files = [root, calc, last, test, ...decoys];
    const result = await selectStructuredContext(files, options, count);
    expect(result.chosen.map((f) => f.path)).toEqual(expect.arrayContaining([root.path, test.path, calc.path]));
    expect(result.links.map((l) => l.symbol)).toEqual(['adjust']);
  });
  it('does not follow a coincidentally matched ordinary word when an explicit function is identified', async () => {
    const entry = { path: 'fetchTotals.ts', content: 'export function fetchTotals(){return 0}' };
    const distractor = {
      path: 'keys.ts',
      content: "import { adjust } from './src/calc'; export function keys(n:number){return adjust(n)}",
    };
    const result = await selectStructuredContext(
      [entry, distractor, calc, last],
      { ...options, task: 'fetchTotals loses keys' },
      count,
    );
    expect(result.links).toEqual([]);
  });
  it('resolves a default identifier in a wrapped JavaScript function and a named re-export', async () => {
    const files = [
      {
        path: 'public.js',
        content:
          "import {inner} from './lib';\nvar deepCopy = curry(function(value){return inner(value)});\nexport default deepCopy;",
      },
      { path: 'lib/index.js', content: "export { default as inner } from './impl.js';" },
      { path: 'lib/impl.js', content: 'function copyValue(x){return {...x}} export default copyValue;' },
    ];
    const result = await selectStructuredContext(files, { task: 'deepCopy', budget: 500, trace: true }, count);
    expect(result.links).toMatchObject([{ caller: 'deepCopy', symbol: 'copyValue', path: 'lib/impl.js' }]);
    expect(result.chosen[1].code).toContain('return {...x}');
  });
  it('keeps both exports from one namespace module but ignores dynamic property access', async () => {
    const files = [
      {
        ...root,
        content:
          "import * as ops from './calc.js';\nexport const useTotal = (v:number) => ops.apply(ops.bias(v)) + ops['extra'](v)",
      },
      {
        ...calc,
        content:
          'export const apply = (v:number) => v;\nexport function bias(v:number){return v+1}\nexport function extra(v:number){return v}',
      },
      ...decoys,
    ];
    const result = await selectStructuredContext(files, options, count);
    expect(result.links.map((l) => l.symbol)).toEqual(['apply', 'bias']);
    expect(result.chosen.filter((f) => f.path === calc.path)).toHaveLength(1);
  });
  it('uses an enclosing function when a stack line points at a local variable declaration', async () => {
    const entry = {
      ...root,
      content:
        "import {adjust} from './calc.js';\nexport function useTotal(v:number) {\n const result=adjust(v);\n return result;\n}",
    };
    const result = await selectStructuredContext([entry, calc, last], { ...options, task: 'src/useTotal.ts:3' }, count);
    expect(result.chosen[0]).toMatchObject({ path: root.path, line: 3 });
    expect(result.links[0]).toMatchObject({ caller: 'useTotal', symbol: 'adjust', line: 3 });
  });
  it('keeps a missing dependency outside the snapshot and reports no invisible call sites', async () => {
    const entry = {
      ...root,
      content: `import {adjust} from './calc.js';\nexport function useTotal(){\n${noise}return adjust(1)\n}`,
    };
    const result = await selectStructuredContext([entry, calc, last], { ...options, budget: 400 }, count);
    expect(result.chosen[0].code).not.toContain('return adjust');
    expect(result.links).toEqual([]);
    const isolated = await selectStructuredContext([root, last], options, count);
    expect(isolated.links).toEqual([]);
    expect(isolated.text).not.toContain('normalize');
  });
});
