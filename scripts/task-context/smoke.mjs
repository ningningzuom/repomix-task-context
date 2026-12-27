import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createCounter } from '../../lib/core/taskContext/bundle.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const counter = await createCounter();
const proc = spawn(process.execPath, ['bin/repomix.cjs', '--mcp', '--sandbox', 'src'], {
  cwd: root,
  stdio: ['pipe', 'pipe', 'inherit'],
  windowsHide: true,
});
const messages = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
const withSemantic = process.argv.includes('--semantic');
const timer = setTimeout(() => proc.kill(), withSemantic ? 90000 : 20000);
let seq = 0;
const emit = (fields) => proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...fields }) + '\n');
async function call(method, params) {
  const id = ++seq;
  emit({ id, method, params });
  for (;;) {
    const next = await messages.next();
    assert(!next.done, 'MCP closed before replying');
    const response = JSON.parse(next.value);
    if (response.id !== id) continue;
    assert(!response.error, JSON.stringify(response.error));
    return response.result;
  }
}
try {
  await call('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'local-check', version: '1' },
  });
  emit({ method: 'notifications/initialized' });
  const name = 'select_task_context';
  const { tools } = await call('tools/list', {});
  assert(tools.some((t) => t.name === name));
  const task = 'split output exceeds max size';
  const result = await call('tools/call', { name, arguments: { task, budget: 1024 } });
  const text = result.content[0].text;
  assert(!result.isError, text);
  assert(counter(text) <= 1024);
  assert(JSON.parse(text).some((f) => f.path === 'core/output/outputSplit.ts'));
  const path = 'core/output/outputSplit.ts';
  const source = readFileSync(new URL('../../src/' + path, import.meta.url), 'utf8').split(/\r?\n/);
  const line = source.findIndex((value) => value.includes('if (nextBytes <= maxBytesPerPart)')) + 1;
  assert(line > 0, 'The example source changed. Choose a nonempty stack frame.');
  const frame = await call('tools/call', { name, arguments: { task: path + ':' + line + ':12', budget: 1024 } });
  const body = frame.content[0].text;
  assert(!frame.isError, body);
  assert(counter(body) <= 1024);
  const [first] = JSON.parse(body);
  assert.equal(first.path, path);
  assert.equal(first.line, line);
  assert.equal(first.code.split(/\r?\n/)[line - first.start], source[line - 1]);
  const structured = await call('tools/call', {
    name,
    arguments: { task: 'chooseDefinition', mode: 'structured', budget: 4096 },
  });
  const selectedText = structured.content[0].text;
  assert(!structured.isError, selectedText);
  assert(counter(selectedText) <= 4096);
  const [definition] = JSON.parse(selectedText);
  assert.equal(definition.symbol, 'chooseDefinition');
  assert.equal(definition.path, 'core/taskContext/structured.ts');
  assert(definition.code.includes('function chooseDefinition('));
  const traced = await call('tools/call', { name, arguments: { task: 'selectContext', mode: 'trace', budget: 4096 } });
  const traceText = traced.content[0].text;
  assert(!traced.isError, traceText);
  assert(counter(traceText) <= 4096);
  const traceFiles = JSON.parse(traceText);
  assert(
    traceFiles.some(
      (f) =>
        f.path === 'core/taskContext/rank.ts' &&
        f.via === 'core/taskContext/bundle.ts' &&
        f.code.includes('function rankFiles('),
    ),
  );
  if (withSemantic) {
    const hints = await call('tools/call', {
      name,
      arguments: {
        task: '如何给检索结果打包',
        mode: 'semantic',
        symbols: ['#unknownExample', 'selectContext'],
        budget: 2048,
      },
    });
    const code = hints.content[0].text;
    assert(!hints.isError, code);
    assert(counter(code) <= 2048 && JSON.parse(code).some((f) => f.symbol === 'selectContext'));
    const invalid = await call('tools/call', {
      name,
      arguments: { task: 'pack', mode: 'semantic', symbols: ['../file.js:7'] },
    });
    assert.equal(invalid.isError, true);
    const answer = await call('tools/call', {
      name,
      arguments: {
        task: '删除注释以后，网址也被截断了',
        translation: 'Removing comments truncates URLs in file content',
        mode: 'semantic',
        budget: 4096,
      },
    });
    const bundle = answer.content[0].text;
    assert(!answer.isError, bundle);
    assert(counter(bundle) <= 4096);
    assert(JSON.parse(bundle).some((file) => file.path === 'core/file/fileManipulate.ts'));
    console.log('Semantic MCP OK. Found the comment removal code from a Chinese symptom.');
  }
  const escaped = await call('tools/call', { name, arguments: { task, directory: '..' } });
  assert.equal(escaped.isError, true);
  console.log('MCP OK. ' + counter(text) + ' tokens. Stack frame, structured search and directory limits verified.');
} finally {
  clearTimeout(timer);
  proc.stdin.end();
  proc.kill();
}

const query = '--split-output 1mb fails with root entry src exceeds max size';
const raw = execFileSync(
  process.execPath,
  ['scripts/task-context/select.mjs', '--root', 'src', '--task', query, '--summary'],
  {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
  },
);
const summary = JSON.parse(raw);
assert(summary.tokens <= 4096 && summary.selected.length > 0);
assert(summary.selected.every((file) => !('code' in file) && (!file.related || !('code' in file.related))));
console.log('CLI OK. Summary excludes source text.');
const traceSummary = JSON.parse(
  execFileSync(
    process.execPath,
    ['scripts/task-context/select.mjs', '--root', 'src', '--mode', 'trace', '--task', 'selectContext', '--summary'],
    { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 20000 },
  ),
);
assert(traceSummary.links.some((l) => l.caller === 'candidatesFor' && l.symbol === 'rankFiles' && l.depth === 2));
assert(!JSON.stringify(traceSummary).includes('"code"'));
console.log('Trace mode OK. MCP and CLI reach the second hop.');

if (withSemantic) {
  const dir = mkdtempSync(join(tmpdir(), 'repomix-private-'));
  try {
    writeFileSync(join(dir, 'sample.ts'), 'class Sample { #foo() { return 42; } }');
    const run = (name) =>
      execFileSync(
        process.execPath,
        [
          'scripts/task-context/select.mjs',
          '--root', dir, '--task', 'wrong result', '--mode', 'semantic', '--budget', '256',
          '--symbol', name, '--symbol', 'missing', '--summary',
        ],
        { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 20000, stdio: 'pipe' },
      );
    for (const name of ['#foo', 'foo']) {
      const output = run(name);
      const { tokens, selected, acceptedSymbol } = JSON.parse(output);
      assert(tokens > 0 && tokens <= 256);
      assert.equal(acceptedSymbol, name);
      assert.equal(selected[0].symbol, '#foo');
      assert.doesNotMatch(output, /"code"|return 42/);
    }
    assert.throws(() => run('##foo'), /JS\/TS identifiers/);
    console.log('Semantic CLI OK. Private names, plain hints and invalid input verified.');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
