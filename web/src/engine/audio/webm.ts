import type { DecodeResult, PcmSink } from "./sink";

/**
 * 最小 WebM/Matroska 解封装：只处理音频 Track（优先 Opus），按 Cluster 读取，
 * 把 SimpleBlock 的 Opus 包交给 WebCodecs AudioDecoder。
 * 这不是完整的 Matroska 实现；对手机/ffmpeg 生成的普通 WebM 足够。
 */

const ID = {
  EBML: 0x1a45dfa3,
  SEGMENT: 0x18538067,
  INFO: 0x1549a966,
  TRACKS: 0x1654ae6b,
  TRACK_ENTRY: 0xae,
  CLUSTER: 0x1f43b675,
  TIMECODE: 0xe7,
  SIMPLE_BLOCK: 0xa3,
  BLOCK_GROUP: 0xa0,
  BLOCK: 0xa1,
  TIMECODE_SCALE: 0x2ad7b1,
  DURATION: 0x4489,
  TRACK_NUMBER: 0xd7,
  TRACK_TYPE: 0x83,
  CODEC_ID: 0x86,
  CODEC_PRIVATE: 0x63a2,
  AUDIO: 0xe1,
  SAMPLING_FREQUENCY: 0xb5,
  CHANNELS: 0x9f,
};

function vintLength(first: number): number {
  for (let i = 0; i < 8; i++) if (first & (0x80 >> i)) return i + 1;
  return 0;
}

function readId(buf: Uint8Array, pos: number): { id: number; len: number } {
  const len = vintLength(buf[pos]);
  if (!len || pos + len > buf.length) throw new Error("EBML ID 解析失败");
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + buf[pos + i];
  return { id, len };
}

function readSize(buf: Uint8Array, pos: number): { size: number; len: number } {
  const len = vintLength(buf[pos]);
  if (!len || pos + len > buf.length) throw new Error("EBML size 解析失败");
  let v = buf[pos] & (0xff >> len);
  for (let i = 1; i < len; i++) v = v * 256 + buf[pos + i];
  const unknown = v === 2 ** (7 * len) - 1;
  return { size: unknown ? -1 : v, len };
}

function readUint(buf: Uint8Array, start: number, len: number): number {
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + buf[start + i];
  return v;
}

function readFloat(buf: Uint8Array, start: number, len: number): number {
  const dv = new DataView(buf.buffer, buf.byteOffset + start, len);
  if (len === 4) return dv.getFloat32(0, false);
  if (len === 8) return dv.getFloat64(0, false);
  return 0;
}

function readString(buf: Uint8Array, start: number, len: number): string {
  return new TextDecoder().decode(buf.subarray(start, start + len)).replace(/\0/g, "");
}

interface Elem {
  id: number;
  start: number; // payload start
  size: number;
  next: number;
}

function* elements(buf: Uint8Array, start = 0, end = buf.length): Generator<Elem> {
  let pos = start;
  while (pos < end) {
    const { id, len: idLen } = readId(buf, pos);
    const { size, len: sizeLen } = readSize(buf, pos + idLen);
    const payload = pos + idLen + sizeLen;
    const realSize = size < 0 ? end - payload : size;
    yield { id, start: payload, size: realSize, next: Math.min(end, payload + realSize) };
    pos = payload + realSize;
  }
}

interface TrackInfo {
  number: number;
  codec: string;
  codecPrivate: Uint8Array | null;
  sampleRate: number;
  channels: number;
}

function parseTracks(buf: Uint8Array): TrackInfo[] {
  const out: TrackInfo[] = [];
  for (const e of elements(buf)) {
    if (e.id !== ID.TRACK_ENTRY) continue;
    const t: TrackInfo = { number: 0, codec: "", codecPrivate: null, sampleRate: 48000, channels: 1 };
    for (const c of elements(buf, e.start, e.start + e.size)) {
      const payload = buf.subarray(c.start, c.start + c.size);
      if (c.id === ID.TRACK_NUMBER) t.number = readUint(buf, c.start, c.size);
      else if (c.id === ID.TRACK_TYPE) {
        /* 2 = audio */
      } else if (c.id === ID.CODEC_ID) t.codec = readString(buf, c.start, c.size);
      else if (c.id === ID.CODEC_PRIVATE) t.codecPrivate = payload;
      else if (c.id === ID.AUDIO) {
        for (const a of elements(buf, c.start, c.start + c.size)) {
          if (a.id === ID.SAMPLING_FREQUENCY) t.sampleRate = Math.round(readFloat(buf, a.start, a.size));
          else if (a.id === ID.CHANNELS) t.channels = readUint(buf, a.start, a.size);
        }
      }
    }
    if (t.number) out.push(t);
  }
  return out;
}

interface Info {
  timecodeScale: number;
  duration: number | null;
}

function parseInfo(buf: Uint8Array): Info {
  const info: Info = { timecodeScale: 1_000_000, duration: null };
  for (const e of elements(buf)) {
    if (e.id === ID.TIMECODE_SCALE) info.timecodeScale = readUint(buf, e.start, e.size);
    else if (e.id === ID.DURATION) {
      const v = readFloat(buf, e.start, e.size);
      if (Number.isFinite(v)) info.duration = v;
    }
  }
  return info;
}

async function readAt(file: File, start: number, end: number): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(start, Math.min(file.size, end)).arrayBuffer());
}

async function readHeader(file: File, pos: number): Promise<{ id: number; header: number; size: number }> {
  const b = await readAt(file, pos, pos + 12);
  const { id, len: idLen } = readId(b, 0);
  const { size, len: sizeLen } = readSize(b, idLen);
  return { id, header: idLen + sizeLen, size };
}

export async function decodeWebm(
  file: File,
  sink: PcmSink,
  onProgress?: (frac: number) => void,
  signal?: AbortSignal
): Promise<DecodeResult> {
  let rangeStart = 0;
  let rangeEnd = file.size;
  let tracks: TrackInfo[] = [];
  let info: Info = { timecodeScale: 1_000_000, duration: null };

  // 先定位 Segment 与 Tracks/Info；再逐 Cluster 解码。
  let pos = 0;
  while (pos < rangeEnd) {
    signal?.throwIfAborted();
    const h = await readHeader(file, pos);
    if (h.id === ID.EBML) {
      pos += h.header + h.size;
      continue;
    }
    if (h.id === ID.SEGMENT) {
      rangeStart = pos + h.header;
      rangeEnd = h.size >= 0 ? Math.min(file.size, rangeStart + h.size) : file.size;
      pos = rangeStart;
      continue;
    }
    if (h.id === ID.INFO || h.id === ID.TRACKS) {
      const payload = await readAt(file, pos + h.header, pos + h.header + h.size);
      if (h.id === ID.INFO) info = parseInfo(payload);
      else tracks = parseTracks(payload);
      pos += h.header + h.size;
      continue;
    }
    if (h.id === ID.CLUSTER) break;
    pos += h.header + (h.size >= 0 ? h.size : rangeEnd - pos);
  }

  const track = tracks.find((t) => t.codec === "A_OPUS") ?? tracks[0];
  if (!track) throw new Error("WebM 中没有音频轨道");
  if (track.codec !== "A_OPUS") throw new Error(`暂不支持 WebM 编码 ${track.codec}（仅支持 Opus）`);

  let errors = 0;
  const parts: Float32Array[] = [];
  let pending = 0;
  let chain: Promise<void> = Promise.resolve();
  let sampleRate = track.codec === "A_OPUS" ? 48000 : track.sampleRate || 48000;
  let channels = track.channels || 1;

  const flush = () => {
    if (!parts.length) return;
    const arr = parts.splice(0, parts.length);
    const n = arr.reduce((s, a) => s + a.length, 0);
    const mono = new Float32Array(n);
    let off = 0;
    for (const a of arr) {
      mono.set(a, off);
      off += a.length;
    }
    pending = 0;
    chain = chain.then(() => sink.push([mono], sampleRate));
  };

  // AudioDecoder 的 output 必须在 configure 前绑定。
  const realDecoder = new AudioDecoder({
    output: (data) => {
      try {
        const chs: Float32Array[] = [];
        for (let c = 0; c < data.numberOfChannels; c++) {
          const a = new Float32Array(data.numberOfFrames);
          data.copyTo(a, { planeIndex: c, format: "f32-planar" });
          chs.push(a);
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
    },
    error: (e) => {
      errors++;
      console.error("WebM Opus decoder error", e);
    },
  });
  realDecoder.configure({
    codec: "opus",
    sampleRate,
    numberOfChannels: channels,
    ...(track.codecPrivate ? { description: track.codecPrivate } : {}),
  });
  let clusterTime = 0;
  pos = rangeStart;
  while (pos < rangeEnd) {
    signal?.throwIfAborted();
    const h = await readHeader(file, pos);
    if (h.id !== ID.CLUSTER) {
      pos += h.header + (h.size >= 0 ? h.size : rangeEnd - pos);
      continue;
    }
    const cluster = await readAt(file, pos + h.header, pos + h.header + h.size);
    for (const e of elements(cluster)) {
      if (e.id === ID.TIMECODE) clusterTime = readUint(cluster, e.start, e.size);
      else if (e.id === ID.SIMPLE_BLOCK) {
        const b = cluster.subarray(e.start, e.start + e.size);
        const tn = readId(b, 0); // 轨道号也是 vint
        const trackNo = tn.id & ((1 << (7 * tn.len)) - 1);
        let p = tn.len;
        const rel = (b[p] << 8) | b[p + 1];
        const relSigned = rel & 0x8000 ? rel - 0x10000 : rel;
        p += 2;
        const flags = b[p++];
        const lacing = (flags >> 1) & 0x3;
        if (trackNo !== track.number) continue;
        if (lacing !== 0) throw new Error("暂不支持带 lacing 的 WebM 音频块");
        const timestamp = Math.round(((clusterTime + relSigned) * info.timecodeScale) / 1000);
        realDecoder.decode(
          new EncodedAudioChunk({
            type: flags & 0x80 ? "key" : "delta",
            timestamp,
            data: b.subarray(p),
          })
        );
      }
    }
    pos += h.header + h.size;
    onProgress?.(pos / rangeEnd);
    for (let i = 0; i < 20 && realDecoder.decodeQueueSize > 80; i++) await new Promise((r) => setTimeout(r, 5));
  }
  await realDecoder.flush();
  flush();
  await chain;
  await sink.close();
  const declared = info.duration ? (info.duration * info.timecodeScale) / 1e9 : null;
  return {
    format: "webm",
    durationSec: sink.durationSec,
    declaredDurationSec: declared,
    sourceSampleRate: sampleRate,
    sourceChannels: channels,
    decodeErrors: errors,
  };
}
