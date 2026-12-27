import { describe, expect, it } from 'vitest';
import type { RawFile } from '../../../src/core/file/fileTypes.js';
import { createTaskIndex } from '../../../src/core/taskContext/rank.js';
import { type SemanticOptions, selectSemanticContext } from '../../../src/core/taskContext/semantic.js';
import { selectStructuredContext } from '../../../src/core/taskContext/structured.js';

const count = (text: string) => text.length;
const file = (content: string, path = 'lib.ts') => ({ content, path });
const clue = file('// refresh token', 'notes.ts');
const guess = 'function draw() {}';
const gap = '// padding\n'.repeat(100);
const defaults = { task: 'refresh token', symbols: ['draw'], budget: 1600, limit: 5 };

async function select(files: RawFile[], options: Partial<SemanticOptions> = {}) {
  const opts = { ...defaults, ...options };
  const result = await selectSemanticContext(files, opts, count);
  expect(await selectSemanticContext(createTaskIndex(files), opts, count)).toEqual(result);
  expect(result.tokens).toBe(count(result.text));
  expect(result.tokens).toBeLessThanOrEqual(opts.budget);
  if (result.chosen.length) expect(result.text).toBe(JSON.stringify(result.chosen));
  return result;
}

async function rejected(files: RawFile[], options: Partial<SemanticOptions> = {}) {
  const expected = await select(files, { ...options, symbols: [] });
  expect(expected.text).toContain('refresh token');
  expect(await select(files, options)).toEqual(expected);
}

describe('visible suggestion support', () => {
  it.each([
    guess,
    `${guess}\nrefresh(token); draw(token);`,
    `${guess} // refresh token`,
    `/** refresh token */\n\n${guess}`,
    `/** refresh token */\nconst other = 0;\n${guess}`,
    `// refresh token\n${guess}`,
    'class A { draw() {} refresh(token) {} }',
    'const draw = 1, other = refresh(token);',
    'const other = refresh(token), draw = 1;',
    'const label = "中文🎨"; function draw() {} refresh(token)',
    'function draw() { return helper } function helper() { refresh(token) }',
  ])('does not accept unrelated evidence in %s', async (content) => {
    await rejected([file(content, 'refresh-token.ts'), clue]);
  });

  it('does not use an unprotected translation to support a protected channel', async () => {
    await rejected([file('function draw(){ refund() }'), clue], { translation: 'refund delay' });
  });

  it.each([
    ['draw', 'function draw() { return token }'],
    ['draw', '/** refresh */\nexport const draw = () => 1'],
    ['draw', 'class A { /** refresh */ draw() {} }'],
    ['refreshUI', 'class A { refreshUI() {} }'],
    ['draw', 'class A { #draw() { return token } }'],
  ])('accepts %s with one local word and a pair elsewhere in %s', async (symbol, content) => {
    const result = await select([file(content), clue], { symbols: [symbol] });
    expect(result.acceptedSymbol).toBe(symbol);
    expect(result.chosen.find((item) => item.path === 'lib.ts')).toMatchObject({
      code: content,
      symbol: content.includes('#') ? '#draw' : symbol,
    });
  });

  it('ignores unrelated private declarations and tries the next exact suggestion once', async () => {
    const files = [file('class A { #draw() {} }\nfunction paint(){ refresh() }'), clue];
    await rejected(files, { symbols: ['draw'] });
    const result = await select(files, { symbols: ['#draw', '#draw', 'paint'] });
    expect(result.acceptedSymbol).toBe('paint');
    expect(result.definitionLines).toEqual({ 'lib.ts': 2 });
    expect(result.chosen.flatMap((f) => f.matches)).not.toContain('draw');
  });

  it('rechecks a clipped JSDoc against the final main range', async () => {
    const files = [file(`/** token ${'padding '.repeat(120)}*/\n${guess}`), clue];
    const wide = await select(files);
    expect(wide.definitionLines).toEqual({ 'lib.ts': 2 });
    const opts = { ...defaults, budget: 480 };
    const packed = await selectStructuredContext(files, { ...opts, task: '`draw` refresh token' }, count);
    expect(packed.chosen.find((f) => f.symbol === 'draw')?.code).toBe(guess);
    await rejected(files, opts);
  });

  it('rejects a completed borrowed declaration after its sole local doc word is trimmed', async () => {
    const root = file(`/** token */\nfunction draw(){\n${' record(value);\n'.repeat(18)}}`, 'impl.ts');
    const donor = '// padding for donor\n'.repeat(100);
    const files = [
      root,
      ...['donor', 'other'].map((name) => file(`${donor}// refresh token\n${donor}`, `${name}.ts`)),
      file('// refresh token', 'tiny.ts'),
    ];
    const options = { ...defaults, budget: 1000, limit: 4 };
    const explicit = { ...options, task: '`draw` refresh token', trace: true };
    const eager = await selectStructuredContext(files, explicit, count, undefined, 'eager');
    const initial = eager.chosen.find((item) => item.path === root.path);
    expect(initial?.symbol).toBeUndefined();
    expect(initial?.code).toContain('/** token */');
    const packed = await selectStructuredContext(files, explicit, count);
    const final = packed.chosen.find((item) => item.path === root.path);
    expect(final).toMatchObject({ symbol: 'draw', start: 2, end: 21 });
    expect(final?.code).not.toContain('/** token */');
    expect(packed.chosen.some((item) => item.path !== root.path && item.code.includes('refresh token'))).toBe(true);
    await rejected(files, options);
  });

  it('allows visible two-hop support across files', async () => {
    const files = [
      file("import { middle } from './util';\nfunction draw(){ middle() }"),
      file('export function middle(){ end() }\nfunction end(){ refresh() }', 'util.ts'),
      clue,
    ];
    const result = await select(files);
    expect(result.acceptedSymbol).toBe('draw');
    expect(result.links.map((l) => [l.from, l.caller, l.line, l.symbol])).toEqual([
      ['lib.ts', 'draw', 2, 'middle'],
      ['util.ts', 'middle', 1, 'end'],
    ]);
    expect(result.chosen.find((item) => item.path === 'util.ts')?.code).toContain('refresh()');
  });

  it('checks only the reached definitions inside a split related range', async () => {
    const code = `function draw(){ first(); second() }\n${gap}function first() {}\nrefresh(token);\nfunction second() {}`;
    const options = { budget: 420 };
    const baseline = await selectStructuredContext(
      [file(code)],
      { ...defaults, ...options, task: '`draw` refresh token', trace: true },
      count,
    );
    expect(baseline.chosen[0].related?.code).toContain('refresh(token)');
    await rejected([file(code.replace('refresh(token);', '// refresh token'))], options);
    const result = await select([file(code.replace('first() {}', 'first() { refresh(token) }'))], options);
    expect(result.acceptedSymbol).toBe('draw');
    expect(result.chosen[0].related?.start).toBe(102);
    expect(result.links.map((l) => l.symbol)).toEqual(['first', 'second']);
  });

  it('does not use a different same-line root or a neighboring helper', async () => {
    await rejected([file('class A { draw() {} } function draw(){ helper() } function helper(){refresh(token)}'), clue]);
    await rejected([file('function draw(){ helper() } function helper() {} refresh(token);'), clue]);
  });

  it('cannot use a word beyond the visible part of a promoted helper', async () => {
    const files = [
      file("import { helper } from './util';\nfunction draw(){ helper() }"),
      file(`export function helper(){\n${gap}return refund;\n}`, 'util.ts'),
      file('// refresh token refund delay', 'hint.ts'),
    ];
    const options = { budget: 740, translation: 'refund delay' };
    const packed = await selectStructuredContext(
      files,
      { ...defaults, ...options, task: '`draw` refresh token', trace: true },
      count,
    );
    expect(packed.links).toHaveLength(1);
    expect(packed.chosen.find((f) => f.path === 'util.ts')?.code).not.toContain('return refund');
    await rejected(files, options);
  });
});

describe('bounded suggestion disambiguation', () => {
  const method = (text: string) => `class Widget { draw() { /* ${text} */ } }`;
  const entry = (word: string, path: string) => file(`function draw(){ /* ${word} */ }`, path);

  it('prefers a later method over repeated matches and preserves the first of two ties', async () => {
    const content = [method('refresh refresh'), method('refresh token'), method('token')].join('\n');
    const result = await select([file(content)]);
    expect(result.definitionLines).toEqual({ 'lib.ts': 2 });
    expect(result.chosen[0].code.split('\n')[1]).toBe(method('refresh token'));
    expect((await select([file(`${content}\n${method('refresh token')}`)])).definitionLines).toEqual({ 'lib.ts': 1 });
    expect((await select([file(content)], { vectors: true })).definitionLines).toEqual({ 'lib.ts': 1 });
  });

  it.each(['draw', '`draw` refresh token', 'lib.ts:1 refresh token'])(
    'leaves direct same-name lookups unchanged for %s',
    async (task) => {
      const content = [method('first'), method('refresh token')].join('\n');
      const files = [file(content), file('function other() { return 1 }', 'other.ts')];
      const baseline = await select(files, { task, symbols: [] });
      const withGuess = await select(files, { task, symbols: ['other', 'draw'] });
      expect(withGuess).toEqual(baseline);
      expect(baseline.definitionLines).toEqual({ 'lib.ts': 1 });
      expect(baseline.chosen[0].symbol).toBe(task.includes('lib.ts:') ? 'Widget' : 'draw');
    },
  );

  it('keeps lexical matches but suppresses declaration and tracing of a losing file', async () => {
    const loser = file('function draw(){ refresh(); helper() }\nfunction helper(){}', 'other.ts');
    const result = await select([loser, entry('refresh token', 'winner.ts')]);
    expect(result.definitionLines).toEqual({ 'winner.ts': 1 });
    expect(result.links).toEqual([]);
    expect(result.chosen.find((f) => f.path === 'other.ts')?.symbol).toBeUndefined();
    expect(result.chosen.map((f) => f.path)).toContain('other.ts');
  });

  it('can trace an imported same-name helper without giving it candidate privileges', async () => {
    const root = file(
      "import { draw as delegate } from './delegate';\nfunction draw(){ /* refresh token */ delegate() }",
    );
    const helper = file('export function draw() { return 1 }', 'delegate.ts');
    const result = await select([root, helper, clue]);
    expect(result.acceptedSymbol).toBe('draw');
    expect(result.links).toContainEqual(
      expect.objectContaining({ from: 'lib.ts', caller: 'draw', path: 'delegate.ts', symbol: 'draw' }),
    );
    expect(result.chosen.find((f) => f.path === 'delegate.ts')?.via).toBe('lib.ts');
  });

  it.each([
    ['refresh', 'refresh', undefined],
    ['refresh', 'token', undefined],
    ['refresh token', 'refund delay', 'refund delay'],
  ])('keeps supported ties and conflicts for %s and %s', async (a, b, translation) => {
    const files = [entry(a, 'a.ts'), entry(b, 'b.ts'), entry('', 'c.ts'), clue];
    const result = await select(files, { translation });
    expect(result.acceptedSymbol).toBe('draw');
    expect(result.definitionLines).toEqual({ 'a.ts': 1, 'b.ts': 1 });
  });

  it('uses the translation to break a tie even when neither channel has a pair', async () => {
    const result = await select([entry('token', 'a.ts'), entry('token refund', 'b.ts')], { translation: 'refund' });
    expect(result.definitionLines).toEqual({ 'b.ts': 1 });
  });

  it('retains empty ties when repeated tokens do not protect either channel', async () => {
    const files = [entry('', 'a.ts'), entry('', 'b.ts'), file('// token token refund refund', 'c.ts')];
    const result = await select(files, { translation: 'refund delay' });
    expect(result.definitionLines).toEqual({ 'a.ts': 1, 'b.ts': 1 });
  });

  it('does not look beyond the bounded declaration pool for a stronger instance', async () => {
    const early = Array.from({ length: 9 }, (_, i) => entry('refresh draw draw draw', `a${i}.ts`));
    const late = entry(`refresh refund ${'padding '.repeat(300)}`, 'z.ts');
    const result = await select([...early, late], { task: 'refresh missing', translation: 'refund', limit: 1 });
    expect(result.definitionLines).toEqual({ 'a0.ts': 1 });
    expect(result.chosen[0].code).toEqual(early[0].content);
  });
});
