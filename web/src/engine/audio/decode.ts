import { MAX_FILE_BYTES } from "../constants";
import type { PcmSink, DecodeResult } from "./sink";
import { decodeMp4 } from "./mp4";
import { decodeWav } from "./wav";
import { decodeMp3 } from "./mp3";
import { decodeFlac } from "./flac";
import { decodeOgg } from "./ogg";
import { decodeAac } from "./aac";
import { decodeWebm } from "./webm";

export type AudioFormat = "m4a" | "wav" | "mp3" | "flac" | "ogg" | "aac" | "webm";

function hasBytes(h: Uint8Array, offset: number, s: string): boolean {
  for (let i = 0; i < s.length; i++) if (h[offset + i] !== s.charCodeAt(i)) return false;
  return true;
}

export async function sniffFormat(file: File): Promise<AudioFormat> {
  const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  if (head.length >= 8 && hasBytes(head, 4, "ftyp")) return "m4a";
  if (head.length >= 12 && hasBytes(head, 0, "RIFF") && hasBytes(head, 8, "WAVE")) return "wav";
  if (head.length >= 4 && hasBytes(head, 0, "fLaC")) return "flac";
  if (head.length >= 4 && hasBytes(head, 0, "OggS")) return "ogg";
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return "webm";
  if (head.length >= 3 && hasBytes(head, 0, "ID3")) return "mp3";
  if (head.length >= 2 && head[0] === 0xff && (head[1] & 0xf0) === 0xf0) {
    return ext === "aac" ? "aac" : "mp3";
  }
  if (["m4a", "mp4"].includes(ext)) return "m4a";
  if (["wav", "wave"].includes(ext)) return "wav";
  if (["mp3", "mp2"].includes(ext)) return "mp3";
  if (["flac"].includes(ext)) return "flac";
  if (["ogg", "opus"].includes(ext)) return "ogg";
  if (["aac", "adts"].includes(ext)) return "aac";
  if (["webm", "weba"].includes(ext)) return "webm";
  throw new Error(`无法识别音频格式（${file.name}）`);
}

export async function decodeAudioFile(
  file: File,
  sink: PcmSink,
  onProgress?: (frac: number) => void,
  signal?: AbortSignal
): Promise<DecodeResult> {
  if (file.size > MAX_FILE_BYTES) throw new Error(`文件超过 ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB 上限`);
  const fmt = await sniffFormat(file);
  let result: DecodeResult;
  switch (fmt) {
    case "m4a":
      result = await decodeMp4(file, sink, onProgress, signal);
      break;
    case "wav":
      result = await decodeWav(file, sink, onProgress, signal);
      break;
    case "mp3":
      result = await decodeMp3(file, sink, onProgress, signal);
      break;
    case "flac":
      result = await decodeFlac(file, sink, onProgress, signal);
      break;
    case "ogg":
      result = await decodeOgg(file, sink, onProgress, signal);
      break;
    case "aac":
      result = await decodeAac(file, sink, onProgress, signal);
      break;
    case "webm":
      result = await decodeWebm(file, sink, onProgress, signal);
      break;
    default:
      throw new Error("不支持的音频格式");
  }
  await sink.close();
  return result;
}
