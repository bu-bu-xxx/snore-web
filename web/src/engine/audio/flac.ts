import { FLACDecoder } from "@wasm-audio-decoders/flac";
import type { DecodeResult, PcmSink } from "./sink";

const CHUNK = 1024 * 1024;

export async function decodeFlac(
  file: File,
  sink: PcmSink,
  onProgress?: (frac: number) => void,
  signal?: AbortSignal
): Promise<DecodeResult> {
  const decoder = new FLACDecoder();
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
        await sink.push(out.channelData as Float32Array[], out.sampleRate || 44100);
      }
      offset = end;
      onProgress?.(offset / file.size);
    }
  } finally {
    // decoder 随 worker 结束回收；部分版本没有 free()，不做强制释放。
  }
  return {
    format: "flac",
    durationSec: sink.durationSec,
    declaredDurationSec: null,
    sourceSampleRate: sampleRate,
    sourceChannels: channels,
    decodeErrors: 0,
  };
}
