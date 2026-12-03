/** 把解码得到的任意采样率/声道 PCM 转成 16k 单声道。纯 JS 实现，可在 Worker 中使用。 */
import { SAMPLE_RATE } from "../constants";

const PHASES = 512;
const TAPS = 16;

const tables = new Map<string, Float32Array>();

function sinc(x: number): number {
  if (Math.abs(x) < 1e-8) return 1;
  const p = Math.PI * x;
  return Math.sin(p) / p;
}

/** 预生成多相窗函数 sinc 系数表。 */
function getTable(srcRate: number): Float32Array {
  const key = String(srcRate);
  const cached = tables.get(key);
  if (cached) return cached;
  const ratio = SAMPLE_RATE / srcRate;
  const fc = 0.5 * Math.min(1, ratio); // cycles / input sample
  const table = new Float32Array(PHASES * TAPS);
  const half = TAPS / 2;
  for (let p = 0; p < PHASES; p++) {
    const frac = p / PHASES;
    for (let k = 0; k < TAPS; k++) {
      const d = k - half + 1 - frac;
      const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * (k + 0.5)) / TAPS); // Hann
      table[p * TAPS + k] = 2 * fc * sinc(2 * fc * d) * win;
    }
  }
  tables.set(key, table);
  return table;
}

function resampleMono(input: Float32Array, srcRate: number): Float32Array {
  if (srcRate === SAMPLE_RATE) return input;
  const ratio = SAMPLE_RATE / srcRate;
  const outLen = Math.max(1, Math.floor(input.length * ratio));
  const out = new Float32Array(outLen);
  const table = getTable(srcRate);
  const half = TAPS / 2;
  for (let i = 0; i < outLen; i++) {
    const pos = i / ratio;
    const base = Math.floor(pos);
    const phase = Math.min(PHASES - 1, Math.round((pos - base) * PHASES));
    const w = phase * TAPS;
    let sum = 0;
    for (let k = 0; k < TAPS; k++) {
      const idx = base + k - half + 1;
      if (idx < 0) continue;
      if (idx >= input.length) break;
      sum += input[idx] * table[w + k];
    }
    out[i] = sum;
  }
  return out;
}

export async function resampleTo16k(channels: Float32Array[], sampleRate: number): Promise<Float32Array> {
  if (!channels.length || !channels[0].length) return new Float32Array(0);
  const mono = downmix(channels);
  if (sampleRate === SAMPLE_RATE) return mono;
  return resampleMono(mono, sampleRate);
}

export function downmix(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  const n = channels[0].length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (const ch of channels) v += ch[i] ?? 0;
    out[i] = v / channels.length;
  }
  return out;
}
