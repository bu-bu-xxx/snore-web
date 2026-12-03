import { HOP_SAMPLES, WINDOW_SAMPLES } from "./constants";
import { readPcmRange } from "../local/opfs";
import type { YamnetScorer } from "./yamnet";

const READ_FRAMES = 2_000_000; // 125s @16k，int16 约 4MB
const CHECKPOINT_WINDOWS = 2000; // 约 5–8 秒检查点，14h 共约 50 次写盘

export interface ScoreData {
  scores: Float32Array;
  rms: Float32Array;
  peak: Float32Array;
}

export interface ScoreOptions {
  /** 从第几个窗继续（续跑）；之前的分数由数组传入。 */
  startWin?: number;
  data?: ScoreData;
  onCheckpoint?: (winDone: number, data: ScoreData) => Promise<void>;
  checkpointEvery?: number;
}

export function windowCount(totalFrames: number): number {
  return totalFrames >= WINDOW_SAMPLES ? 1 + Math.floor((totalFrames - WINDOW_SAMPLES) / HOP_SAMPLES) : 0;
}

/**
 * 从 OPFS 的 16k 单声道 PCM 顺序读，逐窗打分。
 * 窗口网格与 Python 一致：0.975s 窗 / 0.4875s 跳。
 * 支持从 startWin 续跑，并按 checkpointEvery 个窗回调保存检查点。
 */
export async function scorePcmFile(
  jobId: string,
  totalFrames: number,
  scorer: YamnetScorer,
  onProgress?: (frac: number, done: number, total: number) => void,
  signal?: AbortSignal,
  opts: ScoreOptions = {}
): Promise<ScoreData & { windows: number }> {
  const nWin = windowCount(totalFrames);
  const scores = opts.data?.scores ?? new Float32Array(nWin);
  const rms = opts.data?.rms ?? new Float32Array(nWin);
  const peak = opts.data?.peak ?? new Float32Array(nWin);
  if (scores.length !== nWin || rms.length !== nWin || peak.length !== nWin) {
    throw new Error("续跑缓存的窗口数量与音频不一致");
  }
  const checkpointEvery = opts.checkpointEvery ?? CHECKPOINT_WINDOWS;
  let win = Math.max(0, Math.min(opts.startWin ?? 0, nWin));
  let read = win * HOP_SAMPLES;
  let carry = new Float32Array(0);
  let sinceYield = 0;
  let sinceCheckpoint = 0;
  onProgress?.(win / Math.max(1, nWin), win, nWin);

  while (read < totalFrames) {
    signal?.throwIfAborted();
    const take = Math.min(READ_FRAMES, totalFrames - read);
    const chunk = await readPcmRange(jobId, read, read + take);
    read += take;
    let buf: Float32Array;
    if (carry.length) {
      buf = new Float32Array(carry.length + chunk.length);
      buf.set(carry, 0);
      buf.set(chunk, carry.length);
    } else {
      buf = chunk;
    }
    let off = 0;
    while (off + WINDOW_SAMPLES <= buf.length) {
      const w = buf.subarray(off, off + WINDOW_SAMPLES);
      let sum = 0;
      let peakAbs = 0;
      for (let i = 0; i < w.length; i++) {
        const v = w[i];
        sum += v * v;
        const a = Math.abs(v);
        if (a > peakAbs) peakAbs = a;
      }
      const r = Math.sqrt(sum / w.length);
      rms[win] = 20 * Math.log10(Math.max(r, 1e-9));
      peak[win] = peakAbs;
      scores[win] = scorer.snoringScore(w);
      win++;
      off += HOP_SAMPLES;
      sinceYield++;
      sinceCheckpoint++;
      if (sinceYield >= 40) {
        sinceYield = 0;
        onProgress?.(win / Math.max(1, nWin), win, nWin);
        await new Promise((r) => setTimeout(r, 0));
      }
      if (sinceCheckpoint >= checkpointEvery) {
        sinceCheckpoint = 0;
        signal?.throwIfAborted();
        if (opts.onCheckpoint) await opts.onCheckpoint(win, { scores, rms, peak });
      }
    }
    carry = buf.slice(off);
    onProgress?.(win / Math.max(1, nWin), win, nWin);
  }

  return { scores, rms, peak, windows: nWin };
}
