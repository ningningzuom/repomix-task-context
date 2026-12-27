import assert from 'node:assert/strict';
import { createCounter, selectSemanticContext } from '../../../lib/index.js';
const files = [
  {
    path: 'auth/access.ts',
    content:
      '// Send a password reset email when a user forgets their credentials.\nexport function recoverAccess() {}',
  },
  {
    path: 'ui/appearance.ts',
    content: '// Toggle dark mode and change the color theme.\nexport function switchTheme() {}',
  },
  {
    path: 'files/tidy.ts',
    content: '// Clear old entries from the temporary cache.\nexport function expireItems() {}',
  },
];
const count = await createCounter();
for (const [task, want] of [
  ['忘记密码了，怎样重新登录？', 0],
  ['如何开启深色模式？', 1],
  ['Purge expired cache entries', 2],
]) {
  const result = await selectSemanticContext(files, { task, limit: 1, budget: 256, vectors: true }, count);
  assert.equal(result.chosen[0].path, files[want].path);
  assert.equal(result.strategy, 'semantic');
  assert.equal(result.translation, undefined);
  assert(result.tokens <= 256 && result.tokens === count(result.text));
  console.log(task, '→', result.chosen[0].path);
}
