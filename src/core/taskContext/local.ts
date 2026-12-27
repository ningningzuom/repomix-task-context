import path from 'node:path';
import { mergeConfigs } from '../../config/configLoad.js';
import { collectFiles } from '../file/fileCollect.js';
import { searchFiles } from '../file/fileSearch.js';
import { runSecurityCheck } from '../security/securityCheck.js';
import { type ContextOptions, createCounter, selectContext } from './bundle.js';
import { type SemanticOptions, selectSemanticContext } from './semantic.js';
import { selectStructuredContext } from './structured.js';

const source = /\.(?:[cm]?[jt]sx?|vue|svelte|py|rs|go|java|kt|rb|php|c|h|cpp|cs|sh|sql|css|scss|html|swift|dart)$/i;
const maxFileSize = 256 * 1024;

// Use Repomix defaults and ignore files. Never run repository-supplied JS,
// Git hooks or input processors to answer a read-only context query.
export async function loadSources(
  root: string,
  signal?: AbortSignal,
  deps = { searchFiles, collectFiles, runSecurityCheck },
) {
  const cwd = path.resolve(root);
  const config = mergeConfigs(cwd, { input: { maxFileSize } }, {});
  const { filePaths } = await deps.searchFiles(cwd, config, undefined, true);
  const paths = filePaths.filter(
    (name) => source.test(name) && !name.split(/[\\/]/).some((part) => part.startsWith('.')),
  );
  if (paths.length > 10000) throw new Error('Too many files. Select a smaller source directory.');
  const files = [];
  let bytes = 0;
  for (let i = 0; i < paths.length; i += 64) {
    signal?.throwIfAborted();
    const { rawFiles } = await deps.collectFiles(paths.slice(i, i + 64), cwd, config);
    for (const file of rawFiles) {
      bytes += Buffer.byteLength(file.content);
      if (bytes > 64 * 1024 * 1024) throw new Error('Source exceeds 64 MiB. Select a smaller directory.');
      files.push(file);
    }
  }
  signal?.throwIfAborted();
  const suspicious = files.length
    ? await deps.runSecurityCheck(files, undefined, undefined, undefined, undefined, signal)
    : [];
  const blocked = new Set(suspicious.map((file) => file.filePath));
  return files
    .filter((file) => !blocked.has(file.path) && file.content.trim())
    .map((file) => ({
      path: file.path.split(path.sep).join('/'),
      content: file.content,
    }));
}

export type LocalContextOptions = SemanticOptions & {
  mode?: ContextOptions['mode'] | 'structured' | 'trace' | 'semantic';
};
export async function selectLocalContext(root: string, options: LocalContextOptions, signal?: AbortSignal) {
  if ((options.symbols?.length || options.translation !== undefined || options.vectors) && options.mode !== 'semantic')
    throw new Error('Symbols, translation and vectors require semantic mode.');
  const [files, count] = await Promise.all([loadSources(root, signal), createCounter()]);
  signal?.throwIfAborted();
  const { mode, ...query } = options;
  if (mode === 'semantic') return selectSemanticContext(files, query, count, signal);
  return mode === 'structured' || mode === 'trace'
    ? selectStructuredContext(files, { ...query, trace: mode === 'trace' }, count, signal)
    : selectContext(files, { ...query, mode }, count);
}
