import type { DecodeResult, PcmSink } from "./sink";

const CHUNK_BYTES = 4 * 1024 * 1024;

/** WAV/PCM 流式解码（RIFF/WAVE，PCM 8/16/24/32-bit 与 float32）。 */
export async function decodeWav(
  file: File,
  sink: PcmSink,
  onProgress?: (frac: number) => void,
  signal?: AbortSignal
): Promise<DecodeResult> {
  const headLen = Math.min(file.size, 128 * 1024);
  const head = new DataView(await file.slice(0, headLen).arrayBuffer());
  if (head.getUint32(0, true) !== 0x46464952 || head.getUint32(8, true) !== 0x45564157) {
    throw new Error("不是有效的 WAV 文件");
  }

  let fmt: { format: number; channels: number; sampleRate: number; bits: number } | null = null;
  let dataOffset = -1;
  let dataSize = 0;
  let off = 12;
  while (off + 8 <= head.byteLength) {
    const id = head.getUint32(off, true);
    let size = head.getUint32(off + 4, true);
    const body = off + 8;
    if (id === 0x20746d66) {
      // "fmt "
      if (body + 16 > head.byteLength) throw new Error("WAV fmt 块不完整");
      let format = head.getUint16(body, true);
      const channels = head.getUint16(body + 2, true);
      const sampleRate = head.getUint32(body + 4, true);
      const bits = head.getUint16(body + 14, true);
      if (format === 0xfffe && body + 26 <= head.byteLength) {
        format = head.getUint16(body + 24, true);
      }
      fmt = { format, channels, sampleRate, bits };
    } else if (id === 0x61746164) {
      // "data"
      dataOffset = body;
      dataSize = size === 0xffffffff ? file.size - body : size;
      if (dataOffset + dataSize > file.size) dataSize = file.size - dataOffset;
      break;
    }
    off = body + size + (size & 1);
    if (size === 0xffffffff) break;
  }

  if (!fmt) throw new Error("WAV 缺少 fmt 块");
  if (dataOffset < 0) throw new Error("WAV 缺少 data 块");
  if (![1, 3].includes(fmt.format)) throw new Error(`不支持的 WAV 编码（format=${fmt.format}）`);
  if (fmt.channels < 1 || fmt.channels > 8) throw new Error("不支持的 WAV 声道数");
  if (![8, 16, 24, 32].includes(fmt.bits)) throw new Error(`不支持的 WAV 位深（${fmt.bits}）`);

  const bytesPerSample = fmt.bits / 8;
  const frameBytes = bytesPerSample * fmt.channels;
  let read = 0;
  let carry = new Uint8Array(0);

  while (read < dataSize) {
    signal?.throwIfAborted();
    const take = Math.min(CHUNK_BYTES, dataSize - read);
    const buf = new Uint8Array(await file.slice(dataOffset + read, dataOffset + read + take).arrayBuffer());
    read += take;
    let bytes = buf;
    if (carry.length) {
      const merged = new Uint8Array(carry.length + buf.length);
      merged.set(carry, 0);
      merged.set(buf, carry.length);
      bytes = merged;
    }
    const usable = bytes.length - (bytes.length % frameBytes);
    carry = bytes.slice(usable);
    const frames = usable / frameBytes;
    const channels: Float32Array[] = Array.from({ length: fmt.channels }, () => new Float32Array(frames));
    if (fmt.format === 1 && fmt.bits === 16) {
      // 16-bit PCM 快路径：避免逐样本 DataView，14h 文件解码时间差一个数量级。
      const copy = bytes.slice(0, usable);
      const i16 = new Int16Array(copy.buffer, copy.byteOffset, usable >> 1);
      const nch = fmt.channels;
      if (nch === 1) {
        const ch = channels[0];
        for (let i = 0; i < frames; i++) ch[i] = i16[i] / 32768;
      } else {
        for (let i = 0, p = 0; i < frames; i++) {
          for (let c = 0; c < nch; c++) channels[c][i] = i16[p++] / 32768;
        }
      }
    } else if (fmt.format === 3 && fmt.bits === 32) {
      const copy = bytes.slice(0, usable);
      const f32 = new Float32Array(copy.buffer, copy.byteOffset, usable >> 2);
      const nch = fmt.channels;
      if (nch === 1) channels[0].set(f32);
      else for (let i = 0, p = 0; i < frames; i++) for (let c = 0; c < nch; c++) channels[c][i] = f32[p++];
    } else if (fmt.format === 1 && fmt.bits === 32) {
      const copy = bytes.slice(0, usable);
      const i32 = new Int32Array(copy.buffer, copy.byteOffset, usable >> 2);
      const nch = fmt.channels;
      for (let i = 0, p = 0; i < frames; i++) for (let c = 0; c < nch; c++) channels[c][i] = i32[p++] / 2147483648;
    } else if (fmt.format === 1 && fmt.bits === 8) {
      const nch = fmt.channels;
      for (let i = 0, p = 0; i < frames; i++) for (let c = 0; c < nch; c++) channels[c][i] = (bytes[p++] - 128) / 128;
    } else {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, usable);
      let p = 0;
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < fmt.channels; c++) {
          let v: number;
          if (fmt.bits === 24) {
            const b0 = dv.getUint8(p);
            const b1 = dv.getUint8(p + 1);
            const b2 = dv.getUint8(p + 2);
            let x = b0 | (b1 << 8) | (b2 << 16);
            if (x & 0x800000) x |= ~0xffffff;
            v = x / 8388608;
          } else if (fmt.bits === 16) {
            v = dv.getInt16(p, true) / 32768;
          } else {
            v = dv.getInt32(p, true) / 2147483648;
          }
          channels[c][i] = v;
          p += bytesPerSample;
        }
      }
    }
    await sink.push(channels, fmt.sampleRate);
    onProgress?.(read / dataSize);
  }
  // WAV 的 data 块就是实际可读时长；尾部余量不参与分析。
  return {
    format: "wav",
    durationSec: sink.durationSec,
    declaredDurationSec: dataSize / (fmt.sampleRate * frameBytes),
    sourceSampleRate: fmt.sampleRate,
    sourceChannels: fmt.channels,
    decodeErrors: 0,
  };
}
