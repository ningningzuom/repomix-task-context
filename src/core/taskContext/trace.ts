import path from 'node:path';
import type { RawFile } from '../file/fileTypes.js';
import type { Excerpt, PackCandidate } from './bundle.js';
import { type Callable, readCallModule } from './callModule.js';
import { grammar } from './definitions.js';
import type { TaskIndex } from './rank.js';

export interface CallLink {
  from: string;
  caller: string;
  line: number;
  kind: 'call' | 'argument';
  path: string;
  symbol: string;
  start: number;
  end: number;
  depth: number;
}
type Lookup = (path: string) => string | undefined;

// Resolve only explicit relative ESM paths already in the screened snapshot.
// Do not read tsconfig, follow symlinks or guess between multiple targets.
function resolveSource(from: string, source: string, get: Lookup) {
  if (!/^\.\.?\//.test(source) || source.includes('\\')) return;
  const ref = path.posix.join(path.posix.dirname(from), source);
  if (ref === '..' || ref.startsWith('../') || path.posix.isAbsolute(ref)) return;
  if (grammar(ref) && get(ref) !== undefined) return ref;
  const ext = path.posix.extname(ref);
  const alternatives: Record<string, string[]> = {
    '.js': ['.ts', '.tsx'],
    '.jsx': ['.tsx'],
    '.mjs': ['.mts'],
    '.cjs': ['.cts'],
  };
  const options =
    alternatives[ext]?.map((s) => ref.slice(0, -ext.length) + s) ??
    [ref, `${ref}/index`].flatMap((base) =>
      ['.ts', '.js', '.tsx', '.jsx', '.mts', '.mjs', '.cts', '.cjs'].map((s) => base + s),
    );
  const possible = options.filter((p) => get(p) !== undefined);
  return possible.length === 1 ? possible[0] : undefined;
}

interface Target {
  path: string;
  fn: Callable;
}
function key(t: Target) {
  return `${t.path}\0${t.fn.name}`;
}

export async function traceCalls(
  files: RawFile[] | TaskIndex,
  ranked: PackCandidate[],
  limit: number,
  { roots, pinned }: { roots: PackCandidate[]; pinned: PackCandidate[] },
  signal?: AbortSignal,
  suggestion?: string,
) {
  const snapshot = Array.isArray(files) ? new Map(files.map((f) => [f.path, f.content])) : undefined;
  const get: Lookup = Array.isArray(files) ? (name) => snapshot?.get(name) : files.getSource;
  const byPath = new Map(ranked.map((f) => [f.path, f]));
  const cache = new Map<string, Awaited<ReturnType<typeof readCallModule>>>();
  const links: CallLink[] = [];
  async function load(file: string) {
    signal?.throwIfAborted();
    if (cache.has(file)) return cache.get(file);
    const content = get(file);
    if (!content || cache.size >= Math.min(24, limit * 3 + 3)) return;
    const mod = await readCallModule({ path: file, content }, !!suggestion).catch(() => undefined);
    cache.set(file, mod);
    signal?.throwIfAborted();
    return mod;
  }
  async function resolve(from: string, name: string): Promise<Target | undefined> {
    const mod = await load(from);
    const local = mod?.locals.get(name);
    if (local) return { path: from, fn: local };
    const [alias, member] = name.split('.');
    let binding = mod?.imports.get(alias);
    if (member) {
      if (binding?.name !== '*') return;
      binding = { source: binding.source, name: member };
    }
    // Allow a single named barrel between the import and the definition.
    for (let hop = 0; hop < 2 && binding?.source; hop++) {
      const file = resolveSource(from, binding.source, get);
      if (!file) return;
      const next = await load(file);
      const exposed = next?.exports.get(binding.name);
      if (!next || !exposed) return;
      const fn = !exposed.source && next.locals.get(exposed.name);
      if (fn) return { path: file, fn };
      binding = exposed.source ? exposed : next.imports.get(exposed.name);
      from = file;
    }
  }
  const queue: (Target & { depth: number })[] = [];
  const seen = new Set<string>();
  for (const file of roots) {
    const def = file.definition;
    // Module-level bindings cannot resolve private methods. In particular,
    // keep a frame inside a nested class on the method, not its factory.
    if (!def || def.name.startsWith('#')) continue;
    const locals = (await load(file.path))?.locals;
    if (!locals) continue;
    const line = file.line;
    const fn = line ? [...locals.values()].find((f) => f.start <= line && line <= f.end) : locals.get(def.name);
    if (!fn || (!line && fn.start !== def.start)) continue;
    // A compact method and a module-level function can share a name and row.
    if (
      !line &&
      suggestion === def.name &&
      (fn.span?.start.column !== def.span?.start.column || fn.span?.start.row !== def.span?.start.row)
    )
      continue;
    if (line) file.definition = fn;
    const root = { path: file.path, fn, depth: 0 };
    seen.add(key(root));
    queue.push(root);
  }
  const promote: PackCandidate[] = [];
  for (const current of queue) {
    if (current.depth >= 2) continue;
    let added = 0;
    for (const ref of current.fn.references.slice(0, 12)) {
      if (added >= 3 || links.length >= 8) break;
      const target = await resolve(current.path, ref.name);
      if (!target || seen.has(key(target))) continue;
      const { path: dest, fn } = target;
      let file = byPath.get(dest);
      if (dest === current.path || (file && promote.includes(file))) {
        if (!file) continue;
        file.helpers ??= [];
        file.helpers.push(fn);
      } else {
        // A genuine call can reach another declaration with the same name as
        // a suggestion. It is a helper, not an additional suggestion root.
        if (limit === 1 || file?.line || file?.definition || promote.length >= limit - 1) continue;
        if (!file) {
          const content = get(dest);
          if (!content) continue;
          file = { path: dest, content, matches: [], score: 0 };
          byPath.set(dest, file);
        }
        file.definition = fn;
        file.via = current.path;
        promote.push(file);
      }
      seen.add(key(target));
      added++;
      const depth = current.depth + 1;
      links.push({
        from: current.path,
        caller: current.fn.name,
        line: ref.line,
        kind: ref.kind,
        path: dest,
        symbol: fn.name,
        start: fn.start,
        end: fn.end,
        depth,
      });
      queue.push({ ...target, depth });
    }
  }
  if (promote.length) {
    const priority = new Set([...pinned, ...roots, ...promote]);
    const rest = ranked.filter((f) => !priority.has(f));
    ranked.splice(0, ranked.length, ...priority, ...rest);
  }
  return links;
}

// Only show a route when the returned code contains its call site and
// destination. Dropping a first hop also drops its dependent second hop.
export function visibleLinks(links: CallLink[], chosen: Excerpt[]) {
  const covers = (path: string, line: number) => {
    const file = chosen.find((f) => f.path === path);
    return file && [file, file.related].some((r) => r && r.start <= line && line <= r.end);
  };
  const reached = new Set<string>();
  return links.filter((l) => {
    if (l.depth > 1 && !reached.has(`${l.from}\0${l.caller}`)) return false;
    if (!covers(l.from, l.line) || !covers(l.path, l.start)) return false;
    reached.add(`${l.path}\0${l.symbol}`);
    return true;
  });
}
