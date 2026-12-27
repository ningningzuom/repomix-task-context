// Optional adapter. No network or executable configuration from the searched project.
import { Tokenizer } from '@huggingface/tokenizers';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import { asset } from './assets.mjs';

export async function openEncoder() {
  const tokenizer = new Tokenizer(
    JSON.parse(await asset('tokenizer.json')),
    JSON.parse(await asset('tokenizer_config.json')),
  );
  const model = await InferenceSession.create(await asset('model_quantized.onnx'), {
    executionProviders: ['cpu'],
    intraOpNumThreads: 4,
    interOpNumThreads: 1,
  });
  // Encode one sequence at a time. With dynamic quantization a mixed batch
  // can change the vector for an unchanged file when its neighbors change.
  return async (text) => {
    const { ids } = tokenizer.encode(text);
    if (ids.length > 96) {
      ids.length = 96;
      ids[95] = tokenizer.token_to_id('</s>');
    }
    const n = ids.length;
    const tensor = (data) => new Tensor('int64', data, [1, n]);
    const { last_hidden_state: output } = await model.run({
      input_ids: tensor(BigInt64Array.from(ids, BigInt)),
      attention_mask: tensor(new BigInt64Array(n).fill(1n)),
      token_type_ids: tensor(new BigInt64Array(n)),
    });
    const dim = output.dims[2],
      values = output.data,
      vector = new Float32Array(dim);
    for (let i = 0; i < values.length; i++) vector[i % dim] += values[i] / n;
    output.dispose();
    return vector;
  };
}
