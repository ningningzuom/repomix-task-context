import { expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { registerSelectTaskContextTool } from '../../../src/mcp/tools/selectTaskContextTool.js';
import { createMcpServerDouble } from '../../testing/mcpServerDoubles.js';

it('validates ordered JS/TS hints and forwards private names without adding the accepted hint to the response', async () => {
  const server = createMcpServerDouble();
  const text = '[{"path":"sample.ts","symbol":"#x"}]';
  const selectLocalContext = vi.fn().mockResolvedValue({ text, acceptedSymbol: '#x' });
  registerSelectTaskContextTool(server.server, { root: process.cwd(), sandboxed: true }, { selectLocalContext });
  const { inputSchema } = server.registerTool.mock.calls[0][1] as { inputSchema: z.ZodObject };
  expect(inputSchema.shape.symbols.description).toContain('visible declaration reached through its call trace');
  expect(inputSchema.shape.symbols.description).toContain('bounded parse pool');
  const request = { task: 'wrong result', mode: 'semantic', budget: 256 };
  const symbols = ['#x', 'x', '#$_1', 'a'.repeat(80), `#${'a'.repeat(79)}`];
  const result = await server.toolHandler()(inputSchema.parse({ ...request, symbols }));
  expect(selectLocalContext).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ ...request, symbols }),
    undefined,
  );
  expect(result).toEqual({ content: [{ type: 'text', text }] });
  for (const invalid of ['#', '##x', '#1', '#é', 'x()', 'a/b', `#${'a'.repeat(80)}`, 'a'.repeat(81)]) {
    expect(inputSchema.safeParse({ ...request, symbols: [invalid] }).success).toBe(false);
  }
  expect(inputSchema.safeParse({ ...request, symbols: [...symbols, 'sixth'] }).success).toBe(false);
});

it('suggests trace when the local models are missing without exposing paths or the underlying error', async () => {
  const server = createMcpServerDouble();
  const failure = Object.assign(new Error('private model path'), { code: 'ERR_TASK_MODEL_UNAVAILABLE' });
  const selectLocalContext = vi.fn().mockRejectedValue(failure);
  registerSelectTaskContextTool(server.server, { root: process.cwd(), sandboxed: true }, { selectLocalContext });
  const result = await server.toolHandler()({
    directory: '.',
    task: 'recover account',
    budget: 200,
    limit: 2,
    mode: 'semantic',
  });
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result)).toMatch(/local semantic models unavailable.*trace/);
  expect(JSON.stringify(result)).not.toContain('private model path');
});

it('only passes workspace-relative paths and masks host errors', async () => {
  const server = createMcpServerDouble();
  const root = process.cwd();
  const selectLocalContext = vi.fn().mockRejectedValue(new Error(root));
  registerSelectTaskContextTool(server.server, { root, sandboxed: true }, { selectLocalContext });
  const handler = server.toolHandler('select_task_context');
  const invalid = await handler({ directory: '../', task: 'auth', budget: 512, limit: 3 });
  expect(invalid.isError).toBe(true);
  expect(selectLocalContext).not.toHaveBeenCalled();
  const failed = await handler({ directory: '.', task: 'auth', budget: 512, limit: 3 });
  expect(failed.isError).toBe(true);
  expect(JSON.stringify(failed)).not.toContain(JSON.stringify(root).slice(1, -1));
  expect(selectLocalContext).toHaveBeenCalledOnce();
});

it('returns exactly one serialized bundle with no duplicate structured payload', async () => {
  const server = createMcpServerDouble();
  const selectLocalContext = vi.fn().mockResolvedValue({ text: '[{"path":"hello.ts"}]' });
  registerSelectTaskContextTool(server.server, { root: process.cwd(), sandboxed: true }, { selectLocalContext });
  const result = await server.toolHandler()({ directory: '.', task: 'greeting', budget: 200, limit: 2 });
  expect(result).toEqual({ content: [{ type: 'text', text: '[{"path":"hello.ts"}]' }] });
});
