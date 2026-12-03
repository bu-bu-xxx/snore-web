import { createFile } from "mp4box";
import type { DecodeResult, PcmSink } from "./sink";

const FEED_CHUNK = 4 * 1024 * 1024;
const TAIL_SCAN = 32 * 1024 * 1024;

function sleep(ms = 0): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function readAt(file: File, start: number, end: number): Promise<ArrayBuffer> {
  return file.slice(Math.max(0, start), Math.min(file.size, end)).arrayBuffer();
}

function u32(dv: DataView, off: number): number {
  return dv.getUint32(off, false);
}

function ascii(dv: DataView, off: number, len: number): string {
  let s = "";
  for (let i = 0; i < len; i++) s += String.fromCharCode(dv.getUint8(off + i));
  return s;
}

interface Atom {
  start: number;
  size: number;
  type: string;
}

function atomFrom(dv: DataView, pos: number): Atom | null {
  if (pos + 8 > dv.byteLength) return null;
  const size = u32(dv, pos);
  const type = ascii(dv, pos + 4, 4);
  return { start: pos, size, type };
}

/** 找 moov：faststart（moov 在前）或 moov 在文件尾部。 */
async function locateMoov(file: File): Promise<{
  mode: "fast" | "tail" | "whole";
  moovStart: number;
  moovSize: number;
  ftypEnd: number;
}> {
  const headLen = Math.min(file.size, 256 * 1024);
  const headBytes = new Uint8Array(await readAt(file, 0, headLen));
  const dv = new DataView(headBytes.buffer, headBytes.byteOffset, headBytes.byteLength);
  const first = atomFrom(dv, 0);
  const ftypEnd = first && first.type === "ftyp" ? Math.max(8, first.size) : 0;

  let pos = 0;
  while (pos + 8 <= dv.byteLength) {
    const a = atomFrom(dv, pos);
    if (!a || a.size < 8) break;
    if (a.type === "moov") {
      return { mode: "fast", moovStart: pos, moovSize: a.size, ftypEnd };
    }
    if (a.type === "mdat") break;
    pos += a.size;
  }

  // moov 可能在 mdat 之后：从尾部扫 moov 四字符。
  const scanStart = Math.max(0, file.size - TAIL_SCAN);
  const tail = new Uint8Array(await readAt(file, scanStart, file.size));
  for (let i = tail.length - 8; i >= 0; i--) {
    if (tail[i] === 0x6d && tail[i + 1] === 0x6f && tail[i + 2] === 0x6f && tail[i + 3] === 0x76) {
      const start = scanStart + i - 4;
      if (start < 0) continue;
      const sizeBuf = await readAt(file, start, start + 8);
      const sdv = new DataView(sizeBuf);
      const size = u32(sdv, 0);
      if (size >= 8 && start + size <= file.size) {
        return { mode: "tail", moovStart: start, moovSize: size, ftypEnd };
      }
    }
  }
  return { mode: "whole", moovStart: -1, moovSize: 0, ftypEnd };
}

function getAsc(sample: any): Uint8Array | undefined {
  const descs = sample?.description?.esds?.esd?.descs ?? [];
  for (const d of descs) {
    for (const sub of d?.descs ?? []) {
      if (sub?.data?.length) return new Uint8Array(sub.data);
    }
  }
  return undefined;
}

export async function decodeMp4(
  file: File,
  sink: PcmSink,
  onProgress?: (frac: number) => void,
  signal?: AbortSignal
): Promise<DecodeResult> {
  const loc = await locateMoov(file);
  const mp4 = createFile();
  const queue: any[] = [];
  let track: any = null;
  let sampleRate = 0;
  let channels = 0;
  let declaredDurationSec: number | null = null;
  let configured = false;
  let decodeErrors = 0;
  let outputError: Error | null = null;
  let feedDone = false;
  let queueWaiter: (() => void) | null = null;
  const wake = () => {
    queueWaiter?.();
    queueWaiter = null;
  };
  const waitQueue = (max: number) =>
    new Promise<void>((resolve) => {
      if (queue.length <= max) return resolve();
      queueWaiter = resolve;
      const timer = setInterval(() => {
        if (queue.length <= max) {
          clearInterval(timer);
          resolve();
        }
      }, 20);
    });

  let decoder: AudioDecoder | null = null;
  const pcmParts: Float32Array[] = [];
  let pcmFrames = 0;
  let pcmChain: Promise<void> = Promise.resolve();

  const flushPcm = () => {
    if (!pcmParts.length) return;
    const parts = pcmParts.splice(0, pcmParts.length);
    const n = parts.reduce((s, p) => s + p.length, 0);
    const mono = new Float32Array(n);
    let off = 0;
    for (const p of parts) {
      mono.set(p, off);
      off += p.length;
    }
    pcmFrames = 0;
    pcmChain = pcmChain.then(() => sink.push([mono], sampleRate));
  };

  const onOutput = (data: AudioData) => {
    try {
      const chs: Float32Array[] = [];
      for (let c = 0; c < data.numberOfChannels; c++) {
        const arr = new Float32Array(data.numberOfFrames);
        data.copyTo(arr, { planeIndex: c, format: "f32-planar" });
        chs.push(arr);
      }
      const mono = new Float32Array(data.numberOfFrames);
      for (let i = 0; i < mono.length; i++) {
        let v = 0;
        for (const ch of chs) v += ch[i] ?? 0;
        mono[i] = v / Math.max(1, chs.length);
      }
      pcmParts.push(mono);
      pcmFrames += mono.length;
      if (pcmFrames >= sampleRate * 10) flushPcm();
    } catch (e) {
      outputError = e instanceof Error ? e : new Error(String(e));
    } finally {
      data.close();
    }
  };

  const ensureDecoder = (sample: any) => {
    if (configured || !track) return;
    decoder = new AudioDecoder({
      output: onOutput,
      error: (e) => {
        decodeErrors++;
        outputError = e instanceof Error ? e : new Error(String(e));
      },
    });
    const desc = getAsc(sample);
    decoder.configure({
      codec: track.codec,
      sampleRate: track.audio?.sample_rate ?? sampleRate,
      numberOfChannels: track.audio?.channel_count ?? channels,
      ...(desc ? { description: desc } : {}),
    });
    configured = true;
  };

  let readyResolve!: () => void;
  let readyReject!: (e: Error) => void;
  const ready = new Promise<void>((res, rej) => {
    readyResolve = res;
    readyReject = rej;
  });
  mp4.onError = (e: string) => readyReject(new Error(String(e)));
  mp4.onReady = (info: any) => {
    track = info.audioTracks?.[0];
    if (!track) return readyReject(new Error("文件中没有音频轨道"));
    sampleRate = track.audio?.sample_rate || 0;
    channels = track.audio?.channel_count || 0;
    declaredDurationSec = track.duration && track.timescale ? track.duration / track.timescale : null;
    mp4.setExtractionOptions(track.id, null, { nbSamples: 500 });
    mp4.start();
    readyResolve();
  };
  mp4.onSamples = (_id: number, _user: unknown, samples: any[]) => {
    if (!samples?.length) return;
    queue.push(...samples);
    wake();
  };

  // 解码队列消费者
  let consumerDone = false;
  const consume = (async () => {
    while (!feedDone || queue.length) {
      signal?.throwIfAborted();
      if (!queue.length) {
        await sleep(5);
        continue;
      }
      const batch = queue.splice(0, 200);
      for (const s of batch) {
        ensureDecoder(s);
        if (!decoder) continue;
        decoder.decode(
          new EncodedAudioChunk({
            type: "key",
            timestamp: Math.round((s.cts / (track.timescale || 1)) * 1e6),
            duration: Math.round((s.duration / (track.timescale || 1)) * 1e6),
            data: s.data,
          })
        );
      }
      // 简单背压：解码队列过大时等一会儿
      for (let i = 0; i < 200 && decoder.decodeQueueSize > 80; i++) await sleep(10);
      if (outputError) throw outputError;
    }
    if (decoder) {
      await decoder.flush();
      for (let i = 0; i < 200 && decoder.decodeQueueSize > 0; i++) await sleep(10);
    }
    flushPcm();
    await pcmChain;
    consumerDone = true;
  })();

  const feed = async (start: number, end: number) => {
    let pos = start;
    while (pos < end) {
      signal?.throwIfAborted();
      const take = Math.min(FEED_CHUNK, end - pos);
      const ab = await readAt(file, pos, pos + take);
      (ab as any).fileStart = pos;
      mp4.appendBuffer(ab as any);
      pos += take;
      onProgress?.(pos / file.size);
      await waitQueue(5000);
    }
  };

  if (loc.mode === "fast") {
    await feed(0, file.size);
    await ready;
  } else if (loc.mode === "tail") {
    // ftyp → moov → mdat（mdat 位置在 moov 之前）；mp4box 已验证该顺序可解析。
    if (loc.ftypEnd > 0) await feed(0, loc.ftypEnd);
    await feed(loc.moovStart, loc.moovStart + loc.moovSize);
    const mdatStart = loc.ftypEnd;
    const mdatEnd = loc.moovStart;
    const mdatFeed = mdatEnd > mdatStart ? feed(mdatStart, mdatEnd) : Promise.resolve();
    await ready;
    await mdatFeed;
  } else {
    await feed(0, file.size);
    await ready;
  }
  feedDone = true;
  wake();
  mp4.flush();
  await consume;
  await sink.close();
  if (outputError) throw outputError;
  if (!decoder || !configured) throw new Error("未能初始化解码器");
  return {
    format: "m4a",
    durationSec: sink.durationSec,
    declaredDurationSec,
    sourceSampleRate: sampleRate,
    sourceChannels: channels,
    decodeErrors,
  };
}
