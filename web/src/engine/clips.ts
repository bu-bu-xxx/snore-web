import { Muxer, ArrayBufferTarget } from "webm-muxer";
import type { EventItem } from "../types";
import { readPcmRange, writeClipBlob } from "../local/opfs";

export interface ClipPlan {
  startSec: number;
  endSec: number;
  events: EventItem[];
}

/** 留白 + 合并：与 worker.py 的 padded/merged 口径一致。 */
export function planClips(events: EventItem[], padSec: number, mergeGapSec: number): ClipPlan[] {
  const padded = events.map((e) => ({
    startSec: Math.max(0, e.start_sec - padSec),
    endSec: e.end_sec + padSec,
    events: [e],
  }));
  const merged: ClipPlan[] = [];
  for (const seg of padded) {
    const last = merged[merged.length - 1];
    if (last && seg.startSec - last.endSec <= mergeGapSec) {
      last.endSec = Math.max(last.endSec, seg.endSec);
      last.events.push(...seg.events);
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

export async function encodeOpusWebm(pcm: Float32Array): Promise<Blob> {
  if (typeof AudioEncoder === "undefined") throw new Error("AudioEncoder 不可用");
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    audio: { codec: "A_OPUS", numberOfChannels: 1, sampleRate: 16000 },
  });
  let encError: Error | null = null;
  const encoder = new AudioEncoder({
    output: (chunk, meta) => {
      try {
        muxer.addAudioChunk(chunk, meta);
      } catch (e) {
        encError = e instanceof Error ? e : new Error(String(e));
      }
    },
    error: (e) => {
      encError = e instanceof Error ? e : new Error(String(e));
    },
  });
  encoder.configure({ codec: "opus", sampleRate: 16000, numberOfChannels: 1, bitrate: 32000 });
  const block = 16000; // 1s
  for (let off = 0; off < pcm.length; off += block) {
    const n = Math.min(block, pcm.length - off);
    const data = pcm.slice(off, off + n);
    const ad = new AudioData({
      format: "f32-planar",
      sampleRate: 16000,
      numberOfFrames: n,
      numberOfChannels: 1,
      timestamp: Math.round((off / 16000) * 1e6),
      data,
    });
    encoder.encode(ad);
    ad.close();
  }
  await encoder.flush();
  encoder.close();
  if (encError) throw encError;
  muxer.finalize();
  return new Blob([target.buffer], { type: "audio/webm" });
}

export function encodeWav(pcm: Float32Array, sampleRate = 16000): Blob {
  const bytes = pcm.length * 2;
  const buf = new ArrayBuffer(44 + bytes);
  const dv = new DataView(buf);
  const wr = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i));
  };
  wr(0, "RIFF");
  dv.setUint32(4, 36 + bytes, true);
  wr(8, "WAVE");
  wr(12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  wr(36, "data");
  dv.setUint32(40, bytes, true);
  for (let i = 0; i < pcm.length; i++) {
    const v = Math.max(-1, Math.min(1, pcm[i]));
    dv.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

/** 从 OPFS PCM 生成一个片段的 Blob；优先 Opus/WebM，失败回退 WAV。 */
export async function renderClip(jobId: string, plan: ClipPlan): Promise<{ blob: Blob; ext: string }> {
  const start = Math.floor(plan.startSec * 16000);
  const end = Math.ceil(plan.endSec * 16000);
  const pcm = await readPcmRange(jobId, start, end);
  if (!pcm.length) throw new Error("片段区间为空");
  try {
    const blob = await encodeOpusWebm(pcm);
    if (!blob.size) throw new Error("Opus 输出为空");
    return { blob, ext: "webm" };
  } catch (e) {
    console.warn("Opus 编码失败，回退 WAV", e);
    return { blob: encodeWav(pcm), ext: "wav" };
  }
}

export async function saveClip(jobId: string, clipId: number, plan: ClipPlan): Promise<{ path: string; ext: string }> {
  const { blob, ext } = await renderClip(jobId, plan);
  const path = await writeClipBlob(jobId, clipId, blob, ext);
  return { path, ext };
}
