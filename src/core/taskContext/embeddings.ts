import { createHash } from 'node:crypto';

export type Embed = (text: string) => Promise<Float32Array>;

class ModelUnavailableError extends Error {
  readonly code = 'ERR_TASK_MODEL_UNAVAILABLE';
  constructor(cause: unknown) {
    super(
      'Local vector model unavailable. Run npm ci --prefix scripts/task-context/semantic --ignore-scripts and node scripts/task-context/semantic/setup.mjs, or omit vectors.',
      { cause },
    );
  }
}

let encoder: Promise<Embed> | undefined;
// Only a digest and the model vector survive a request. Do not cache queries or
// persist repository text. A new process starts with an empty cache.
const vectors = new Map<string, Promise<Float32Array>>();
const capacity = 24000;
async function initialize(): Promise<Embed> {
  try {
    const adapter = new URL('../../../scripts/task-context/semantic/runtime.mjs', import.meta.url);
    const runtime: { openEncoder: () => Promise<Embed> } = await import(adapter.href);
    return await runtime.openEncoder();
  } catch (error) {
    encoder = undefined;
    throw new ModelUnavailableError(error);
  }
}

export const embedLocal: Embed = async (text) => {
  encoder ??= initialize();
  const encode = await encoder;
  if (!text.startsWith('passage: ')) return encode(text);
  const key = createHash('sha256').update(text).digest('hex');
  const cached = vectors.get(key);
  if (cached) {
    vectors.delete(key);
    vectors.set(key, cached);
    return cached;
  }
  const pending = encode(text);
  vectors.set(key, pending);
  if (vectors.size > capacity) vectors.delete(vectors.keys().next().value as string);
  try {
    return await pending;
  } catch (error) {
    if (vectors.get(key) === pending) vectors.delete(key);
    throw error;
  }
};
