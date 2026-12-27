import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createCounter } from '../../../src/core/taskContext/bundle.js';
import { createTaskIndex } from '../../../src/core/taskContext/rank.js';
import { selectSemanticContext } from '../../../src/core/taskContext/semantic.js';

let count: (text: string) => number;
beforeAll(async () => {
  count = await createCounter();
});

const guess = { path: 'theme.ts', content: 'export function repaint() {}' };
const clue = { path: 'auth.ts', content: '// refresh token expired' };
const options = { task: 'refresh token expired', budget: 256, limit: 1 };
const pad = '// padding for a distant location\n'.repeat(150);

describe('semantic suggestion evidence', () => {
  it.each(['repaint', '  ｒｅｐａｉｎｔ  ', 'x', 'to', '$'])(
    'prefers a complete standalone %s over suggestions',
    async (task) => {
      const name = task.trim().normalize('NFKC');
      const file = { path: 'tool.ts', content: `function ${name}() {}` };
      const files = [file, { path: 'other.ts', content: 'function render() {}' }];
      const result = await selectSemanticContext(files, { ...options, task, symbols: ['render'] }, count);
      expect(result.acceptedSymbol).toBeUndefined();
      expect(result.chosen[0]).toMatchObject({ symbol: name, code: file.content });
    },
  );

  it.each(['fix repaint please', '修复 repaint 问题'])(
    'keeps an ordinary word in prose subordinate in %s',
    async (task) => {
      const files = [guess, { path: 'other.ts', content: 'function render() {}' }];
      const result = await selectSemanticContext(files, { ...options, task, symbols: ['render'] }, count);
      expect(result.acceptedSymbol).toBe('render');
      expect(result.chosen[0].symbol).toBe('render');
    },
  );

  it('does not promote an incomplete or clipped plain declaration', async () => {
    const files = [guess, { path: 'other.ts', content: `function render() {\n${pad}}` }];
    const result = await selectSemanticContext(files, { ...options, task: 'render', symbols: ['repaint'] }, count);
    expect(result.acceptedSymbol).toBe('repaint');
    const task = `${' '.repeat(1988)}repaintUIBar`;
    const partial = { path: 'partial.ts', content: 'function repaintUI() {}' };
    const clipped = await selectSemanticContext([partial], { ...options, task, translation: 'go' }, count);
    expect(clipped.chosen[0].code).toBe(partial.content);
    expect(clipped.chosen[0].symbol).toBeUndefined();
  });

  it('finds a short standalone method on a compact class and ignores references', async () => {
    const file = { path: 'inline.ts', content: 'class C { x() {} }' };
    const files = [guess, { path: 'decoy.ts', content: '// x()' }, file];
    const result = await selectSemanticContext(files, { ...options, task: 'x', symbols: ['repaint'] }, count);
    expect(result.chosen[0]).toMatchObject({ symbol: 'x', code: file.content });
    expect(result.acceptedSymbol).toBeUndefined();
  });

  it('verifies a standalone method beyond a same-named file containing only a comment', async () => {
    const method = { path: 'tool.ts', content: 'class C { repaint() {} }' };
    const files = [
      { path: 'repaint.ts', content: '// repaint' },
      method,
      { path: 'view.ts', content: 'function render() {}' },
    ];
    for (const source of [files, createTaskIndex(files)]) {
      const result = await selectSemanticContext(source, { ...options, task: 'repaint', symbols: ['render'] }, count);
      expect(result.chosen[0]).toMatchObject({ symbol: 'repaint', code: method.content });
      expect(result.acceptedSymbol).toBeUndefined();
    }
  });

  it('reuses the unsuccessful direct trace as the no-hint fallback without translation', async () => {
    const index = createTaskIndex([guess, clue]);
    const rank = vi.spyOn(index, 'rank');
    const result = await selectSemanticContext(
      index,
      { ...options, task: 'refreshToken', symbols: ['repaint'] },
      count,
    );
    expect(result.chosen[0].code).toEqual(clue.content);
    expect(rank.mock.calls.filter(([task]) => task === 'refreshToken')).toHaveLength(2);
  });

  it.each([
    { task: 'refresh token expired' },
    { task: '刷新令牌失效' },
    { task: '怎么办', translation: 'refresh token expired' },
    { task: 'refresh token expired', translation: 'unrelated phrase' },
    { task: 'unrelated phrase', translation: 'refresh token expired' },
  ])('preserves actual source lines for %j and returns the exact no-hint result', async (query) => {
    const files = [guess, clue];
    const opts = { ...options, ...query };
    const baseline = await selectSemanticContext(files, opts, count);
    expect(baseline.chosen[0].code).toBe(clue.content);
    for (const input of [files, createTaskIndex(files)]) {
      const result = await selectSemanticContext(input, { ...opts, symbols: ['repaint'] }, count);
      expect(result).toEqual(baseline);
    }
  });

  it.each([
    ['refresh token', 'refund delay', 'refund delay'],
    ['refresh token', 'refund delay', 'refresh token'],
  ])('protects both channels of %s and %s even when the guess retains %s', async (task, translation, retained) => {
    const files = [
      { ...clue, content: '// refresh token refund delay' },
      { ...guess, content: `${guess.content} // ${retained}` },
    ];
    const query = { ...options, task, translation };
    const result = await selectSemanticContext(files, { ...query, symbols: ['repaint'] }, count);
    expect(result).toEqual(await selectSemanticContext(files, query, count));
    expect(result.chosen[0].code).toContain('refresh token refund delay');
  });

  it('compares actual lines beyond the first eight matches, even within one file', async () => {
    const terms = 'one two three four five six seven eight';
    const file = { ...guess, content: `${guess.content}\n${pad}// ${terms.split(' ').join('\n// ')}\n${clue.content}` };
    const opts = { ...options, task: `${terms} refresh token expired` };
    const result = await selectSemanticContext([file], { ...opts, symbols: ['repaint'] }, count);
    expect(result.acceptedSymbol).toBeUndefined();
    expect(result.chosen[0].code).toContain(clue.content.slice(3));
    expect(result.chosen[0].matches).not.toContain('expired');
  });

  it('rejects two guesses without a matching pair and computes the fallback once', async () => {
    const files = [
      guess,
      clue,
      { path: 'weak.ts', content: 'function weak() {} // refresh refresh\n// token' },
      { path: 'renew.ts', content: 'function renew() { /* refresh token expired */ }' },
    ];
    const index = createTaskIndex(files);
    const rank = vi.spyOn(index, 'rank');
    const result = await selectSemanticContext(index, { ...options, symbols: ['repaint', 'weak', 'renew'] }, count);
    expect(result.acceptedSymbol).toBe('renew');
    expect(result.chosen[0]).toMatchObject({ symbol: 'renew', code: files[3].content });
    expect(rank.mock.calls.filter(([task]) => task === options.task)).toHaveLength(2);
  });

  it('accepts two distinct words in place of three in the main excerpt', async () => {
    const file = { ...guess, content: 'export function repaint() { /* refresh token */ }' };
    const source = [file, clue];
    expect((await selectSemanticContext(source, options, count)).chosen[0].code).toBe(clue.content);
    const result = await selectSemanticContext(source, { ...options, symbols: ['repaint'] }, count);
    expect(result.acceptedSymbol).toBe('repaint');
    expect(result.chosen[0].code).toBe(file.content);
  });

  it('accepts a pair found only in another selected file', async () => {
    const file = { ...guess, content: "import { helper } from './utils';\nfunction repaint(){ helper() }" };
    const helper = { path: 'utils.ts', content: 'export function helper(){ /* token expired */ }' };
    const source = [file, helper, clue];
    const opts = { ...options, limit: 2 };
    expect((await selectSemanticContext(source, opts, count)).text).toContain(clue.content);
    const result = await selectSemanticContext(source, { ...opts, symbols: ['repaint'] }, count);
    expect(result.acceptedSymbol).toBe('repaint');
    expect(result.chosen.map((f) => f.code)).toEqual([file.content, helper.content]);
  });

  it('accepts two words in the related excerpt even when the main excerpt loses the original three', async () => {
    const file = {
      path: 'worker.ts',
      content: `function repaint() { helper() }\n${pad}function helper(){ /* refresh token */ }\n${pad}${clue.content}`,
    };
    expect((await selectSemanticContext([file], options, count)).text).toContain(clue.content);
    const result = await selectSemanticContext([file], { ...options, symbols: ['repaint'] }, count);
    expect(result.acceptedSymbol).toBe('repaint');
    expect(result.chosen[0].related?.code).toContain('refresh token');
    expect(result.chosen[0].code).toBe('function repaint() { helper() }');
    expect(result.text).not.toContain(clue.content);
  });

  it('retains the exact translation, related line and call navigation when rejecting a suggestion', async () => {
    const file = {
      path: 'worker.ts',
      content: `function locate(){ helper() }\n${pad}function helper(){ /* refresh token expired */ }`,
    };
    const opts = { ...options, translation: 'locate()' };
    const baseline = await selectSemanticContext([guess, file], opts, count);
    expect(baseline.chosen[0].related?.code).toContain('refresh token expired');
    expect(baseline.links).toHaveLength(1);
    expect(baseline.definitionLines).toEqual({ 'worker.ts': 1 });
    const result = await selectSemanticContext([guess, file], { ...opts, symbols: ['repaint'] }, count);
    expect(result).toEqual(baseline);
  });

  it.each(['// refresh refresh refresh\n// token', '// refresh refund', '// unrelated'])(
    'allows guesses against weak evidence %s',
    async (content) => {
      const file = { path: 'refresh-token.ts', content };
      const result = await selectSemanticContext(
        [guess, file],
        { ...options, translation: 'refund delay', symbols: ['repaint'] },
        count,
      );
      expect(result.acceptedSymbol).toBe('repaint');
      expect(result.chosen[0].code).toBe(guess.content);
    },
  );

  it('skips the comparison and vector inference for a complete vector-mode suggestion', async () => {
    const index = createTaskIndex([guess, clue]);
    const rank = vi.spyOn(index, 'rank');
    const embed = vi.fn(async () => Float32Array.of(1));
    const result = await selectSemanticContext(
      index,
      { ...options, vectors: true, symbols: ['repaint'] },
      count,
      undefined,
      { embed },
    );
    expect(result.acceptedSymbol).toBe('repaint');
    expect(embed).not.toHaveBeenCalled();
    expect(rank.mock.calls.filter(([task]) => task === options.task)).toHaveLength(1);
  });
});
