import {writeGestures} from './chimera-wire.mjs';
import {encodeWavSlice} from '../audio_tools.mjs';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
let engine, dictionary;
async function fetchBytes(name) {
  const response = await fetch(new URL(name, import.meta.url));
  if (!response.ok) throw new Error('无法载入 Chimera 文件');
  return response.arrayBuffer();
}
function call(fn, args) {
  const input = encoder.encode(JSON.stringify({fn, ...args}));
  const ptr = engine.chimera_alloc(input.length);
  let status;
  try {
    new Uint8Array(engine.memory.buffer, ptr, input.length).set(input);
    status = engine.chimera_call(ptr, input.length);
  } finally {
    engine.chimera_free(ptr, input.length);
  }
  const result = JSON.parse(decoder.decode(new Uint8Array(
    engine.memory.buffer, engine.chimera_result_ptr(), engine.chimera_result_len()
  )));
  if (status) throw new Error(result.error);
  return result;
}
async function englishPhrases(text) {
  if (!dictionary) {
    const bytes = await fetchBytes('cmudict.txt.gz');
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    call('g2pLoad', {text: await new Response(stream).text()});
    dictionary = true;
  }
  return call('g2pPhrases', {text});
}
function render(plan, voice) {
  if (!plan.segments.length) throw new Error('没有可合成的音段');
  if (plan.end > 25 || plan.gestures.length > 2048) throw new Error('合成内容过长，请缩短输入');
  const sampleRate = 24000;
  const blockSize = 4096;
  const signal = new Float32Array(Math.ceil((plan.end + .25) * sampleRate));
  const handle = engine.engine_new(sampleRate);
  try {
    engine.engine_set_body(handle, Number(voice === 'female'), Number(voice === 'child'));
    const count = writeGestures(engine.memory.buffer, engine.engine_records(handle), plan.gestures, 2048);
    engine.engine_schedule(handle, count, 0, 1);
    for (let offset = 0; offset < signal.length; offset += blockSize) {
      const length = Math.min(blockSize, signal.length - offset);
      const ptr = engine.engine_render(handle, length);
      signal.set(new Float32Array(engine.memory.buffer, ptr, length), offset);
    }
  } finally {
    engine.engine_free(handle);
  }
  return encodeWavSlice({channels: [signal], numberOfChannels: 1, sampleRate}, 0, signal.length / sampleRate);
}
self.onmessage = async ({data}) => {
  try {
    engine ??= (await WebAssembly.instantiate(await fetchBytes('chimera.wasm'), {})).instance.exports;
    if (data.kind === 'status') return self.postMessage({available: true});
    const voice = data.voice ?? 'male';
    const options = {body: voice, t0: .05, englishSpeech: true, rate: (data.rate ?? 145) / 145};
    let phrases, warnings = '';
    if (data.kind === 'text' || data.kind === 'analyze') {
      phrases = await englishPhrases(data.text);
      if (data.kind === 'analyze') {
        const ipa = phrases.map(phrase => phrase.segments.map(s => s.ipa).join('')).join(' ');
        if (!ipa) throw new Error('请输入可辨认的英语单词');
        return self.postMessage({text: data.text, ipa, espeak: '网页使用 Chimera / CMUdict'});
      }
    } else {
      const skipped = call('skippedIpa', {text: data.ipa});
      warnings = Object.values(skipped).flat().join(' · ');
      phrases = data.ipa.split('/').map(text => ({
        segments: call('tokenizeIpa', {text: text.trim()}), pause: .30,
      })).filter(phrase => phrase.segments.length);
    }
    const plan = call('planPhrases', {phrases, options});
    const wav = render(plan, voice);
    const marks = plan.segments.map(s => s.ipa + '@' + s.t0.toFixed(2)).join(' ');
    self.postMessage({wav, warnings, marks}, [wav.buffer]);
  } catch (error) {
    self.postMessage({error: error.message});
  }
};
