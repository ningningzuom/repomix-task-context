import { beforeAll, describe, expect, it } from 'vitest';
import { createCounter } from '../../../src/core/taskContext/bundle.js';
import { readDefinitions } from '../../../src/core/taskContext/definitions.js';
import { createTaskIndex } from '../../../src/core/taskContext/rank.js';
import { selectSemanticContext, symbolPattern } from '../../../src/core/taskContext/semantic.js';
import { selectStructuredContext } from '../../../src/core/taskContext/structured.js';

let count: (text: string) => number;
beforeAll(async () => {
  count = await createCounter();
});
const target = { path: 'store.js', content: 'class Store {\n  #saveData() {\n    return true;\n  }\n}' };
const options = { task: '怎么办', budget: 320, limit: 1 };
const offline = {
  embed: async () => {
    throw Error('unexpected inference');
  },
};

describe('private method lookup', () => {
  it.each(['js', 'ts', 'tsx'])(
    'retains the complete method range in %s and excludes fields and references',
    async (ext) => {
      const file = {
        path: `widget.${ext}`,
        content: [
          'class Widget {',
          '  #value;',
          '  #callback = () => this.#run();',
          '  // #fake() {}',
          '  async #run() {',
          '    return "#fake()";',
          '  }',
          '}',
        ].join('\n'),
      };
      expect(await readDefinitions(file)).toEqual([
        { name: 'Widget', start: 1, end: 8 },
        { name: '#run', start: 5, end: 7 },
      ]);
    },
  );
  it.each([false, true])(
    'distinguishes TS private modifiers from private names regardless of order (reverse %s)',
    async (reverse) => {
      const methods = ['private saveData() {}', '#saveData() {}'];
      if (reverse) methods.reverse();
      const files = [{ path: 'saveData.ts', content: ['class Store {', ...methods, '}'].join('\n') }];
      for (const name of ['saveData', '#saveData']) {
        const result = await selectStructuredContext(
          files,
          { ...options, task: `fix this.${name}()`, trace: true },
          count,
        );
        expect(result.chosen[0].symbol).toBe(name);
        expect(result.definitionLines).toEqual({
          'saveData.ts': methods.findIndex((m) => m.includes('#') === name.startsWith('#')) + 2,
        });
      }
    },
  );
  it('accepts a single optional hash within the ASCII identifier length limit', async () => {
    for (const name of ['x'.repeat(80), `#${'a'.repeat(79)}`, '#$_2', '#_'])
      expect(symbolPattern.test(name)).toBe(true);
    for (const name of ['#', '##x', '#2x', '#x()', '#a.b', '#a/b', '#文', `#${'x'.repeat(80)}`]) {
      await expect(selectSemanticContext([target], { ...options, symbols: [name] }, count)).rejects.toThrow(
        /identifiers/,
      );
    }
    await expect(selectSemanticContext([target], { ...options, symbols: Array(6).fill('#x') }, count)).rejects.toThrow(
      /identifiers/,
    );
  });
  it.each(['x', 'to'])('recognizes #%s with no lexical evidence in tasks and hints', async (name) => {
    const files = [{ path: 'code.ts', content: `class Store {\n #${name}() {}\n}` }];
    for (const input of [files, createTaskIndex(files)]) {
      const direct = await selectStructuredContext(input, { ...options, task: `#${name}` }, count);
      expect(direct.chosen[0]).toMatchObject({ symbol: `#${name}`, matches: [] });
      for (const task of [`fix #${name}`, `this.#${name}()`, `\`#${name}\``]) {
        const exact = await selectSemanticContext(
          input,
          { ...options, task, vectors: true },
          count,
          undefined,
          offline,
        );
        expect(exact.text).toEqual(direct.text);
        expect(exact.acceptedSymbol).toBeUndefined();
      }
      for (const symbol of [name, `#${name}`]) {
        const result = await selectSemanticContext(
          input,
          { ...options, vectors: true, symbols: [symbol] },
          count,
          undefined,
          offline,
        );
        expect(result.acceptedSymbol).toBe(symbol);
        expect(result.text).toEqual(direct.text);
      }
    }
  });
  it('tries exact suggestions before ordered unique aliases and reports both names', async () => {
    const other = { path: 'other.ts', content: 'class Other { #later() {} }' };
    const files = [target, other, { path: 'exact.ts', content: 'export const fallback = 1;' }];
    for (const exact of ['fallback', '#later']) {
      const result = await selectSemanticContext(files, { ...options, symbols: ['saveData', exact] }, count);
      expect(result.acceptedSymbol).toBe(exact);
      expect(result.chosen[0].symbol).toBe(exact);
    }
    const opts = { ...options, symbols: ['saveData', 'later'] };
    const result = await selectSemanticContext(files, opts, count);
    expect(result.acceptedSymbol).toBe('saveData');
    expect(result.chosen).toMatchObject([
      { path: target.path, symbol: '#saveData', start: 1, end: 5, code: target.content },
    ]);
    expect(result.definitionLines).toEqual({ 'store.js': 2 });
    expect(result.text).toBe(JSON.stringify(result.chosen));
    expect(count(result.text)).toBe(result.tokens);
    expect(result.tokens).toBeLessThanOrEqual(options.budget);
    expect(await selectSemanticContext(createTaskIndex(files), opts, count)).toEqual(result);
    expect(
      (await selectSemanticContext(files, { ...options, task: 'saveData' }, count)).chosen[0].symbol,
    ).toBeUndefined();
  });
  it('does not confuse decoys, test files or unsupported files with private methods', async () => {
    const decoys = [
      { path: '#saveData.ts', content: 'class State { #saveData = () => 1; }' },
      { path: 'other.js', content: '// #saveData(){}\n"saveData";' },
      { path: 'tests/store.js', content: target.content },
      { path: 'module.py', content: target.content },
    ];
    const query = { ...options, symbols: ['saveData'] };
    expect((await selectSemanticContext(decoys, query, count)).acceptedSymbol).toBeUndefined();
    expect((await selectSemanticContext([...decoys, target], query, count)).acceptedSymbol).toBe('saveData');
  });
  it('never downgrades an explicit private name to a public declaration', async () => {
    const files = [{ path: 'saveData.ts', content: 'function saveData() {}' }];
    for (const task of ['#saveData', 'this.#saveData()', 'fix `#saveData`']) {
      const result = await selectStructuredContext(files, { ...options, task }, count);
      expect(result.chosen[0].symbol).toBeUndefined();
      expect(result.definitionLines).toEqual({});
    }
    expect(
      (await selectSemanticContext(files, { ...options, symbols: ['#saveData'] }, count)).acceptedSymbol,
    ).toBeUndefined();
  });
  it.each(['spec/store.js', 'lib/store.tests.ts', 'test-d/store.ts'])(
    'excludes %s from private verification without changing ordinary declaration lookup',
    async (path) => {
      const test = { path, content: target.content };
      for (const name of ['saveData', '#saveData']) {
        const query = { ...options, symbols: [name] };
        expect((await selectSemanticContext([test], query, count)).acceptedSymbol).toBeUndefined();
        const result = await selectSemanticContext([test, target], query, count);
        expect(result.chosen[0]).toMatchObject({ path: target.path, symbol: '#saveData' });
      }
      const frame = await selectStructuredContext([test], { ...options, task: `#saveData at ${path}:3` }, count);
      expect(frame.chosen[0].line).toBe(3);
      expect(frame.chosen[0].symbol).toBeUndefined();
      const plain = { path, content: 'function saveData() {}' };
      const result = await selectStructuredContext([plain], { ...options, task: 'saveData()' }, count);
      expect(result.chosen[0].symbol).toBe('saveData');
    },
  );
  it.each([{ symbols: ['saveData'] }, { translation: 'fix saveData()' }])(
    'keeps an explicit private name private despite a conflicting hint %j',
    async (hint) => {
      const plain = { path: 'saveData.ts', content: 'function saveData() {}' };
      for (const files of [[plain], [plain, target, { ...target, path: 'other.ts' }]]) {
        for (const task of ['fix #saveData', `fix ${' '.repeat(1987)}#saveData`]) {
          const result = await selectSemanticContext(files, { ...options, task, ...hint }, count);
          expect(result.acceptedSymbol).toBeUndefined();
          expect(result.chosen).toHaveLength(1);
          expect(result.chosen[0].symbol).toBeUndefined();
          expect(result.definitionLines).toEqual({});
        }
      }
    },
  );
  it('does not infer a shorter private name when a translation clips the task', async () => {
    const files = [{ path: 'store.ts', content: 'class State { #save() {} }' }];
    const task = `fix ${' '.repeat(1987)}#saveData`;
    for (const translation of [undefined, 'fix']) {
      const result = await selectSemanticContext(files, { ...options, task, translation }, count);
      expect(result.chosen[0].symbol).toBeUndefined();
      expect(result.definitionLines).toEqual({});
    }
    const explicit = await selectSemanticContext(files, { ...options, task, translation: 'fix #save' }, count);
    expect(explicit.chosen[0].symbol).toBe('#save');
  });
  it('does not let a clipped private name override an exact suggestion', async () => {
    const files = [{ path: 'store.ts', content: 'class State { #sav() {} }\nfunction go() {}' }];
    const task = `fix ${' '.repeat(1987)}#saveData`;
    const result = await selectSemanticContext(files, { ...options, task, symbols: ['go'] }, count);
    expect(result.acceptedSymbol).toBe('go');
    expect(result.chosen[0].symbol).toBe('go');
    expect(result.definitionLines).toEqual({ 'store.ts': 2 });
  });
  it('leaves ambiguous private names unresolved unless a frame locates a declaration', async () => {
    const duplicate = { path: 'another.ts', content: 'class Another {\n #saveData() {}\n}' };
    for (const files of [[target, duplicate], [{ ...target, content: `${target.content}\n${duplicate.content}` }]]) {
      for (const symbol of ['#saveData', 'saveData']) {
        const result = await selectSemanticContext(files, { ...options, symbols: [symbol] }, count);
        expect(result.acceptedSymbol).toBeUndefined();
      }
      const result = await selectStructuredContext(files, { ...options, task: '#saveData' }, count);
      expect(result.definitionLines).toEqual({});
      const frame = await selectSemanticContext(
        files,
        { ...options, task: 'store.js:3', symbols: ['#saveData'] },
        count,
      );
      expect(frame.chosen[0]).toMatchObject({ line: 3, symbol: '#saveData' });
      expect(frame.acceptedSymbol).toBeUndefined();
    }
  });
  it('keeps the frame alone when the same line contains both private methods', async () => {
    const content = 'class A {\n #saveData() {} } class B { #saveData() {}\n}';
    const files = [{ path: 'store.js', content }];
    for (const task of ['#saveData at store.js:2', 'store.js:2']) {
      const result = await selectSemanticContext(files, { ...options, task }, count);
      expect(result.chosen[0]).toMatchObject({ path: 'store.js', line: 2 });
      expect(result.chosen[0].symbol).toBeUndefined();
      expect(result.definitionLines).toEqual({});
    }
  });
  it('keeps the innermost private method at a frame inside an enclosing function', async () => {
    const content = 'function factory() {\n  class A {\n    #saveData() {}\n  }\n  return A;\n}';
    const result = await selectSemanticContext(
      [{ path: 'factory.js', content }, target],
      { ...options, task: 'factory.js:3' },
      count,
    );
    expect(result.chosen[0]).toMatchObject({ path: 'factory.js', line: 3, symbol: '#saveData' });
    expect(result.definitionLines).toEqual({ 'factory.js': 3 });
  });
  it('disambiguates matching methods on different lines even in one-line classes', async () => {
    const files = [{ path: 'store.js', content: 'class A { #saveData() {} }\nclass B { #saveData() {} }' }];
    const result = await selectStructuredContext(files, { ...options, task: '#saveData at store.js:2' }, count);
    expect(result.chosen[0]).toMatchObject({ line: 2, symbol: '#saveData' });
    expect(result.definitionLines).toEqual({ 'store.js': 2 });
  });
  it('still considers already verified files after another name exceeds the remaining parse budget', async () => {
    const files = [
      { ...target, content: `// #missing()\n${target.content}` },
      ...Array.from({ length: 8 }, (_, i) => ({ path: `${i}.js`, content: '// #missing()' })),
      { path: 'unrelated.js', content: 'class B { #other() {} }' },
    ];
    const result = await selectSemanticContext(
      files,
      { ...options, symbols: ['#missing', '#other', '#saveData'] },
      count,
    );
    expect(result.acceptedSymbol).toBe('#saveData');
  });
  it('blocks aliases for ordinary declarations outside the budget or lexical pool', async () => {
    const huge = { path: 'large.ts', content: `function saveData(){\n${'  log();\n'.repeat(800)}}` };
    for (const files of [
      [target, huge],
      [
        { path: 'a.ts', content: 'class A { #to() {} }' },
        { path: 'b.ts', content: 'const to = 1;' },
      ],
    ]) {
      const name = files[0] === target ? 'saveData' : 'to';
      const result = await selectSemanticContext(files, { ...options, symbols: [name] }, count);
      expect(result.acceptedSymbol).toBeUndefined();
      const explicit = await selectSemanticContext(files, { ...options, symbols: [`#${name}`] }, count);
      expect(explicit.acceptedSymbol).toBe(`#${name}`);
    }
  });
  it('fails closed on parse errors, oversized sources and excess relevant files', async () => {
    const refs = Array.from({ length: 9 }, (_, i) => ({ path: `${i}.js`, content: '// #saveData()' }));
    const valid = await selectSemanticContext([target, ...refs.slice(1)], { ...options, symbols: ['saveData'] }, count);
    expect(valid.acceptedSymbol).toBe('saveData');
    for (const extra of [
      refs,
      [{ path: 'bad.ts', content: 'class Bad { #saveData(' }],
      [{ path: 'long.ts', content: `// #saveData${' '.repeat(256 * 1024)}` }],
    ]) {
      for (const symbol of ['saveData', '#saveData']) {
        const result = await selectSemanticContext([target, ...extra], { ...options, symbols: [symbol] }, count);
        expect(result.acceptedSymbol).toBeUndefined();
      }
    }
  });
  it('restores the task and translation when only part of a method fits', async () => {
    const files = [
      { ...target, content: target.content.replace('return true;', 'log();\n'.repeat(800)) },
      { path: 'match.ts', content: '// retry later' },
    ];
    const opts = { ...options, translation: 'retry later' };
    const fallback = await selectSemanticContext(files, opts, count);
    expect(fallback.chosen[0].path).toBe('match.ts');
    for (const symbol of ['saveData', '#saveData']) {
      expect(await selectSemanticContext(files, { ...opts, symbols: [symbol] }, count)).toEqual(fallback);
    }
    const direct = await selectStructuredContext(files, { ...options, task: '#saveData' }, count);
    expect(direct.chosen[0].symbol).toBeUndefined();
    expect(direct.definitionLines).toEqual({});
    expect(direct.tokens).toBeLessThanOrEqual(options.budget);
  });
});
