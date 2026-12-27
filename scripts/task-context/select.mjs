import { selectLocalContext } from '../../lib/index.js';
import { parseArgs } from 'node:util';
import { metadata } from './metadata.mjs';

try {
  // A pasted CLI error such as "--split-output 1mb fails" is a single
  // argument. Preserve missing-value errors when the next word is an option.
  const args = process.argv.slice(2);
  const pos = args.findIndex((arg) => arg === '--task' || arg === '-t');
  if (pos >= 0 && /^-.*\s/s.test(args[pos + 1] ?? '')) {
    args.splice(pos, 2, '--task=' + args[pos + 1]);
  }
  const {
    values: { task, root, budget, limit, mode, summary, symbol: symbols, translation, vectors },
  } = parseArgs({
    args,
    options: {
      task: { type: 'string', short: 't' },
      root: { type: 'string', default: '.' },
      budget: { type: 'string', default: '4096' },
      limit: { type: 'string', default: '8' },
      mode: { type: 'string', default: 'linked' },
      summary: { type: 'boolean', default: false },
      translation: { type: 'string' },
      vectors: { type: 'boolean' },
      symbol: { type: 'string', multiple: true },
    },
  });
  if (!task || !['keyword', 'bm25', 'linked', 'structured', 'trace', 'semantic'].includes(mode)) {
    throw new Error(
      'node scripts/task-context/select.mjs --task="fix login" [--root .] [--budget 4096] [--limit 8] [--mode keyword|bm25|linked|structured|trace|semantic] [--translation text] [--symbol name ...] [--vectors] [--summary]',
    );
  }
  const result = await selectLocalContext(root, {
    task,
    budget: Number(budget),
    limit: Number(limit),
    mode,
    symbols,
    translation,
    vectors,
  });
  if (summary) {
    console.log(
      JSON.stringify(
        {
          tokens: result.tokens,
          candidates: result.candidates,
          selected: result.chosen.map(metadata),
          links: mode === 'trace' || result.strategy === 'trace' ? result.links : undefined,
          strategy: result.strategy,
          acceptedSymbol: result.acceptedSymbol,
          translation: result.translation,
          evidence: result.evidence,
        },
        null,
        2,
      ),
    );
  } else {
    process.stderr.write(result.tokens + ' / ' + budget + ' tokens, ' + result.chosen.length + ' files\n');
    process.stdout.write(result.text);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
