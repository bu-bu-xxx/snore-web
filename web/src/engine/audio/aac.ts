import type { DecodeResult, PcmSink } from "./sink";

const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
const CHUNK = 512 * 1024;

/** 裸 AAC（ADTS）流式解码。 */
export async function decodeAac(
  file: File,
  sink: PcmSink,
  onProgress?: (frac: number) => void,
  signal?: AbortSignal
): Promise<DecodeResult> {
  let decoder: AudioDecoder | null = null;
  let sampleRate = 0;
  let channels = 0;
  let errors = 0;
  let configured = false;

  const parts: Float32Array[] = [];
  let pending = 0;
  let chain: Promise<void> = Promise.resolve();

  const flush = () => {
    if (!parts.length) return;
    const p = parts.splice(0, parts.length);
    const n = p.reduce((s, a) => s + a.length, 0);
    const mono = new Float32Array(n);
    let off = 0;
    for (const a of p) {
      mono.set(a, off);
      off += a.length;
    }
    pending = 0;
    chain = chain.then(() => sink.push([mono], sampleRate));
  };

  const onOutput = (data: AudioData) => {
    try {
      if (frameIndex < 3) console.log("aac output", data.numberOfFrames, data.sampleRate, data.numberOfChannels);
      const chs: Float32Array[] = [];
      for (let c = 0; c < data.numberOfChannels; c++) {
        const arr = new Float32Array(data.numberOfFrames);
        data.copyTo(arr, { planeIndex: c, format: "f32-planar" });
        chs.push(arr);
      }
      const mono = new Float32Array(data.numberOfFrames);
      for (let i = 0; i < mono.length; i++) {
        let v = 0;
        for (const c of chs) v += c[i] ?? 0;
        mono[i] = v / Math.max(1, chs.length);
      }
      parts.push(mono);
      pending += mono.length;
      if (pending >= sampleRate * 10) flush();
    } finally {
      data.close();
    }
  };

  const ensure = (asc: Uint8Array) => {
    if (configured) return;
    decoder = new AudioDecoder({
      output: onOutput,
      error: (e) => {
        errors++;
        console.error("AAC decoder error", e);
      },
    });
    decoder.configure({
      codec: "mp4a.40.2",
      sampleRate,
      numberOfChannels: channels,
      description: asc,
    });
    configured = true;
  };

  let buf = new Uint8Array(0);
  let offset = 0;
  let frameIndex = 0;
  while (offset < file.size) {
    signal?.throwIfAborted();
    const end = Math.min(file.size, offset + CHUNK);
    const chunk = new Uint8Array(await file.slice(offset, end).arrayBuffer());
    offset = end;
    let bytes = new Uint8Array(buf.length + chunk.length);
    bytes.set(buf);
    bytes.set(chunk, buf.length);
    let p = 0;
    while (p + 7 <= bytes.length) {
      if (bytes[p] !== 0xff || (bytes[p + 1] & 0xf0) !== 0xf0) {
        p++;
        continue;
      }
      const profile = (bytes[p + 2] >> 6) & 0x3;
      const freqIdx = (bytes[p + 2] >> 2) & 0xf;
      const chCfg = ((bytes[p + 2] & 0x1) << 2) | ((bytes[p + 3] >> 6) & 0x3);
      const frameLen = ((bytes[p + 3] & 0x3) << 11) | (bytes[p + 4] << 3) | ((bytes[p + 5] >> 5) & 0x7);
      if (frameLen < 7 || p + frameLen > bytes.length) break;
      const sr = RATES[freqIdx];
      if (!sr || !chCfg) throw new Error("不支持的 ADTS AAC 配置");
      if (!configured) {
        sampleRate = sr;
        channels = chCfg;
        const asc = new Uint8Array([(profile + 1) << 3 | (freqIdx >> 1), ((freqIdx & 1) << 7) | (chCfg << 3)]);
        ensure(asc);
      }
      const headerLen = bytes[p + 1] & 0x1 ? 7 : 9;
      const data = bytes.subarray(p + headerLen, p + frameLen);
      if (frameIndex < 3) console.log("aac frame", p, frameLen, headerLen, data.length, sampleRate, channels);
      decoder!.decode(
        new EncodedAudioChunk({
          type: "key",
          timestamp: Math.round((frameIndex++ * 1024 * 1e6) / Math.max(1, sampleRate)),
          data,
        })
      );
      p += frameLen;
    }
    buf = bytes.slice(p);
    onProgress?.(offset / file.size);
    for (let i = 0; i < 20 && decoder && decoder.decodeQueueSize > 80; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  if (decoder) {
    await decoder.flush();
  }
  flush();
  await chain;
  await sink.close();
  return {
    format: "aac",
    durationSec: sink.durationSec,
    declaredDurationSec: null,
    sourceSampleRate: sampleRate,
    sourceChannels: channels,
    decodeErrors: errors,
  };
}
