// Explicit one-time download. The selector and demo never invoke this script.
import { mkdir, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { asset, directory, hashes, revision, translationRevision, verify } from './assets.mjs';

const { values } = parseArgs({ options: { 'legacy-translation': { type: 'boolean' } } });
await mkdir(directory, { recursive: true });
if (values['legacy-translation']) await mkdir(new URL('zh/', directory), { recursive: true });
for (const name of Object.keys(hashes)) {
  const translation = name.startsWith('zh/');
  if (translation && !values['legacy-translation']) continue;
  try {
    await asset(name);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    const model = translation
      ? 'opus-mt-zh-en/resolve/' + translationRevision
      : 'multilingual-e5-small/resolve/' + revision;
    const path = (name.endsWith('.onnx') ? 'onnx/' : '') + name.split('/').at(-1);
    const response = await fetch('https://huggingface.co/Xenova/' + model + '/' + path, {
      signal: AbortSignal.timeout(300000),
    });
    if (!response.ok) throw new Error('Download failed: ' + response.status + ' ' + name);
    const bytes = verify(name, new Uint8Array(await response.arrayBuffer()));
    await writeFile(new URL(name, directory), bytes, { flag: 'wx' });
  }
  console.log('Verified', name);
}
