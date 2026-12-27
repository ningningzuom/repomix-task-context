import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const revision = '761b726dd34fb83930e26aab4e9ac3899aa1fa78';
export const translationRevision = '39d480d52a9ea3065a1f117adfe4dbc55de10e6f';
export const directory = new URL('../../../.private/semantic/', import.meta.url);
export const hashes = {
  'zh/tokenizer_config.json': '08849acc0a539c4749d8665e9d6217735503a97871ccebeea8a762d5fba1acf7',
  'zh/config.json': '293d318fce41dbf04114eac45037bb88a32d7c4ee21011a75e24a8b98ca45ad1',
  'zh/tokenizer.json': 'b306d0301cf280bfd647d7067b5ade2a97b987e6d678df110703c002433643ff',
  'zh/encoder_model_quantized.onnx': '84d5e171b626bc8b6b220d022ac58696e9528c25deeacca62b5cbf4364547a99',
  'zh/decoder_model_quantized.onnx': 'debcc3054b9ff9aaed972bd6e251a459abe1e2f1402da1efa63163dc2f46ef73',
  'model_quantized.onnx': 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193',
  'tokenizer.json': '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39',
  'tokenizer_config.json': 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b',
};
export function verify(name, bytes) {
  if (createHash('sha256').update(bytes).digest('hex') !== hashes[name])
    throw new Error('Unexpected model file: ' + name);
  return bytes;
}
export async function asset(name) {
  return verify(name, await readFile(new URL(name, directory)));
}
