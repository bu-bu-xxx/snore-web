import { OggVorbisDecoder } from "@wasm-audio-decoders/ogg-vorbis";
import { OggOpusDecoder } from "ogg-opus-decoder";
import type { DecodeResult, PcmSink } from "./sink";

const CHUNK = 1024 * 1024;

function findBytes(haystack: Uint8Array, needle: string): number {
  const n = new TextEncoder().encode(needle);
  outer: for (let i = 0; i <= haystack.length - n.length; i++) {
    for (let j = 0; j < n.length; j++) if (haystack[i + j] !== n[j]) continue outer;
    return i;
  }
  return -1;
}

export async function decodeOgg(
  file: File,
  sink: PcmSink,
  onProgress?: (frac: number) => void,
  signal?: AbortSignal
): Promise<DecodeResult> {
  const head = new Uint8Array(await file.slice(0, 128 * 1024).arrayBuffer());
  const opus = findBytes(head, "OpusHead") >= 0;
  const vorbis = findBytes(head, "vorbis") >= 0;
  if (!opus && !vorbis) throw new Error("无法识别的 Ogg 编码（仅支持 Opus/Vorbis）");
  const decoder: any = opus ? new OggOpusDecoder({ speechQualityEnhancement: false }) : new OggVorbisDecoder();
  await decoder.ready;
  let offset = 0;
  let sampleRate = 0;
  let channels = 0;
  try {
    while (offset < file.size) {
      signal?.throwIfAborted();
      const end = Math.min(file.size, offset + CHUNK);
      const data = new Uint8Array(await file.slice(offset, end).arrayBuffer());
      const out = await decoder.decode(data);
      if (out?.samplesDecoded) {
        sampleRate = out.sampleRate || sampleRate;
        channels = out.channelData?.length || channels;
        await sink.push(out.channelData as Float32Array[], out.sampleRate || 48000);
      }
      offset = end;
      onProgress?.(offset / file.size);
    }
  } finally {
    // decoder 随 worker 结束回收；部分版本没有 free()，不做强制释放。
  }
  return {
    format: opus ? "ogg/opus" : "ogg/vorbis",
    durationSec: sink.durationSec,
    declaredDurationSec: null,
    sourceSampleRate: sampleRate,
    sourceChannels: channels,
    decodeErrors: 0,
  };
}
