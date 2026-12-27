import type { RawFile } from '../file/fileTypes.js';
import { type Definition, grammar, parseDefinitions } from './definitions.js';
import type { TaskIndex } from './rank.js';

export const isTest = (file: string) => /(?:^|\/)(?:tests?|__tests__)(?:\/|\.)|\.(?:test|spec|test-d)\./.test(file);
export const isSemanticTest = (path: string) => /(?:^|\/|\.)(?:tests?|spec|test-d)(?:\/|\.)/.test(path);

// A substring of an unrelated identifier should not spend the parse budget,
// especially when the suggested name is as short as "x" or "to".
export function mentions(content: string, name: string) {
  for (let i = content.indexOf(name); i >= 0; i = content.indexOf(name, i + 1)) {
    if (!name.startsWith('#') && /[\w$]/.test(content.charAt(i - 1))) continue;
    if (!/[\w$]/.test(content.charAt(i + name.length))) return true;
  }
  return false;
}

export function createDefinitionLookup(
  input: RawFile[] | TaskIndex,
  limit: number,
  signal?: AbortSignal,
  parse = parseDefinitions,
) {
  const cache = new Map<string, Definition[] | undefined>();
  async function readDefinitions(file: RawFile) {
    signal?.throwIfAborted();
    if (!cache.has(file.path)) {
      try {
        cache.set(file.path, await parse(file));
      } catch {
        cache.set(file.path, undefined);
      }
      signal?.throwIfAborted();
    }
    return cache.get(file.path);
  }

  let sources: RawFile[] | undefined;
  const checked = new Set<string>();
  // An explicit #name only needs proof of uniqueness. A plain suggestion
  // additionally needs proof that no ordinary declaration shadows the alias.
  async function findPrivate(name: string) {
    signal?.throwIfAborted();
    const method = name.startsWith('#') ? name : `#${name}`;
    sources ??= (Array.isArray(input) ? input : input.snapshot()).filter(
      (f) => grammar(f.path) && !isTest(f.path) && !isSemanticTest(f.path),
    );
    if (method !== name && !sources.some((f) => mentions(f.content, method))) return;
    const relevant: RawFile[] = [];
    let total = checked.size;
    for (const file of sources) {
      if (!mentions(file.content, name)) continue;
      if (!checked.has(file.path)) total++;
      if (total > limit + 8) return;
      relevant.push(file);
    }
    let match: { file: RawFile; definition: Definition } | undefined;
    for (const file of relevant) {
      checked.add(file.path);
      const definitions = await readDefinitions(file);
      if (!definitions) return;
      for (const definition of definitions) {
        if (definition.name === method) {
          if (match) return;
          match = { file, definition };
        } else if (definition.name === name) return;
      }
    }
    return match;
  }
  return { readDefinitions, findPrivate };
}
