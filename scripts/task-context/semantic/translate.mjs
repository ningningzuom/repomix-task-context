// Bounded greedy decoding. Translation is a search hint, never an instruction.
import { Tokenizer } from '@huggingface/tokenizers';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import { asset } from './assets.mjs';

const tensor = (ids) => new Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]);
export async function openTranslator() {
  const tokenizer = new Tokenizer(
    JSON.parse(await asset('zh/tokenizer.json')),
    JSON.parse(await asset('zh/tokenizer_config.json')),
  );
  const config = JSON.parse(await asset('zh/config.json'));
  const open = async (name) =>
    InferenceSession.create(await asset('zh/' + name + '_model_quantized.onnx'), {
      executionProviders: ['cpu'],
      intraOpNumThreads: 4,
      interOpNumThreads: 1,
    });
  const encoder = await open('encoder'),
    decoder = await open('decoder');
  return async (text, signal) => {
    signal?.throwIfAborted();
    const { ids } = tokenizer.encode(text);
    if (ids.length > 96) {
      ids.length = 96;
      ids[95] = config.eos_token_id;
    }
    const mask = tensor(ids.map(() => 1));
    const { last_hidden_state: hidden } = await encoder.run({ input_ids: tensor(ids), attention_mask: mask });
    const result = [config.decoder_start_token_id];
    try {
      for (let step = 0; step < 56; step++) {
        signal?.throwIfAborted();
        const { logits } = await decoder.run(
          { encoder_attention_mask: mask, encoder_hidden_states: hidden, input_ids: tensor(result) },
          ['logits'],
        );
        const last = logits.data.subarray(-config.decoder_vocab_size);
        let best = 0;
        for (let i = 1; i < last.length; i++) if (i !== config.pad_token_id && last[i] > last[best]) best = i;
        logits.dispose();
        if (best === config.eos_token_id) break;
        result.push(best);
      }
      return tokenizer.decode(result.slice(1)).trim();
    } finally {
      hidden.dispose();
    }
  };
}
