/** OPFS：放 16k 单声道 PCM 临时文件和回听片段；IndexedDB 只放元数据。
 *
 * 临时 PCM 用 int16 存储（14h 约 1.6GB），避免 float32 的 3.2GB 占用；
 * Chrome 对单个 OPFS 文件曾有约 2GB 的实现上限，int16 也留出余量。
 */

const ROOT = "snore-local";
const TMP = "tmp";
const CLIPS = "clips";
const PCM_EXT = ".pcm16";
/** 旧版本用 float32 存 .pcm；启动清理时直接删掉，不能按 int16 误读。 */
const LEGACY_PCM_EXT = ".pcm";

async function rootDir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(ROOT, { create: true });
}

async function subDir(name: string, create = true): Promise<FileSystemDirectoryHandle> {
  const root = await rootDir();
  return root.getDirectoryHandle(name, { create });
}

function floatToInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    let v = samples[i];
    if (!(v === v)) v = 0; // NaN
    v = v < -1 ? -1 : v > 1 ? 1 : v;
    out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return out;
}

function int16ToFloat(samples: Int16Array): Float32Array {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    out[i] = samples[i] < 0 ? samples[i] / 0x8000 : samples[i] / 0x7fff;
  }
  return out;
}

export interface PcmWriter {
  write(samples: Float32Array): Promise<void>;
  close(): Promise<void>;
  readonly frames: number;
}

export async function createPcmWriter(jobId: string): Promise<PcmWriter> {
  const dir = await subDir(TMP);
  const handle = await dir.getFileHandle(`${jobId}${PCM_EXT}`, { create: true });
  // 覆盖旧文件，避免上次中断留下的半截数据被追加。
  const writable = await handle.createWritable({ keepExistingData: false });
  let frames = 0;
  let closed = false;
  return {
    get frames() {
      return frames;
    },
    async write(samples: Float32Array) {
      if (closed) throw new Error("PCM writer already closed");
      if (!samples.length) return;
      const i16 = floatToInt16(samples);
      await writable.write(i16.buffer as ArrayBuffer);
      frames += samples.length;
    },
    async close() {
      if (closed) return;
      closed = true;
      await writable.close();
    },
  };
}

async function pcmHandle(jobId: string): Promise<File | null> {
  const dir = await subDir(TMP, false);
  try {
    const handle = await dir.getFileHandle(`${jobId}${PCM_EXT}`, { create: false });
    return await handle.getFile();
  } catch {
    return null;
  }
}

export async function pcmFile(jobId: string): Promise<File | null> {
  try {
    return await pcmHandle(jobId);
  } catch {
    return null;
  }
}

export async function pcmFrames(jobId: string): Promise<number> {
  const f = await pcmFile(jobId);
  return f ? Math.floor(f.size / 2) : 0;
}

export async function readPcmRange(jobId: string, startSample: number, endSample: number): Promise<Float32Array> {
  const f = await pcmFile(jobId);
  if (!f) throw new Error("PCM 临时文件不存在");
  const total = Math.floor(f.size / 2);
  const start = Math.max(0, Math.floor(startSample));
  const end = Math.max(start, Math.min(Math.floor(endSample), total));
  if (end <= start) return new Float32Array(0);
  const buf = await f.slice(start * 2, end * 2).arrayBuffer();
  return int16ToFloat(new Int16Array(buf));
}

export async function writeClipBlob(jobId: string, clipId: number, blob: Blob, ext = "webm"): Promise<string> {
  const clips = await subDir(CLIPS);
  const jobDir = await clips.getDirectoryHandle(jobId, { create: true });
  const name = `${String(clipId).padStart(4, "0")}.${ext}`;
  const handle = await jobDir.getFileHandle(name, { create: true });
  const w = await handle.createWritable({ keepExistingData: false });
  await w.write(blob);
  await w.close();
  return `${CLIPS}/${jobId}/${name}`;
}

export async function readClipBlob(jobId: string, path: string): Promise<Blob | null> {
  try {
    const parts = path.split("/");
    if (parts.length !== 3 || parts[0] !== CLIPS) return null;
    const clips = await subDir(CLIPS, false);
    const jobDir = await clips.getDirectoryHandle(jobId, { create: false });
    const handle = await jobDir.getFileHandle(parts[2], { create: false });
    return await handle.getFile();
  } catch {
    return null;
  }
}

export async function deleteTempPcm(jobId: string): Promise<void> {
  try {
    const tmp = await subDir(TMP, false);
    await tmp.removeEntry(`${jobId}${PCM_EXT}`).catch(() => {});
    await tmp.removeEntry(`${jobId}${LEGACY_PCM_EXT}`).catch(() => {});
  } catch {
    /* noop */
  }
}

/** 启动时清理：删除旧 float32 临时文件，以及不再需要续跑的 job 的临时 PCM。 */
export async function cleanupTempFiles(keepJobIds: Set<string>): Promise<number> {
  let removed = 0;
  try {
    const tmp = await subDir(TMP, false);
    const names: string[] = [];
    const iterable = tmp as unknown as { keys(): AsyncIterableIterator<string> };
    for await (const name of iterable.keys()) names.push(name);
    for (const name of names) {
      const isPcm16 = name.endsWith(PCM_EXT);
      const isLegacy = name.endsWith(LEGACY_PCM_EXT);
      if (!isPcm16 && !isLegacy) continue;
      const jobId = name.slice(0, name.length - (isPcm16 ? PCM_EXT.length : LEGACY_PCM_EXT.length));
      if (isLegacy || !keepJobIds.has(jobId)) {
        await tmp.removeEntry(name).catch(() => {});
        removed++;
      }
    }
  } catch {
    /* 目录不存在等 */
  }
  return removed;
}

export async function deleteClipDir(jobId: string): Promise<void> {
  try {
    const clips = await subDir(CLIPS, false);
    await clips.removeEntry(jobId, { recursive: true }).catch(() => {});
  } catch {
    /* noop */
  }
}

export async function deleteJobFiles(jobId: string): Promise<void> {
  await deleteTempPcm(jobId);
  await deleteClipDir(jobId);
}

export async function deleteAllFiles(): Promise<void> {
  try {
    const root = await rootDir();
    for (const name of [TMP, CLIPS]) {
      await root.removeEntry(name, { recursive: true }).catch(() => {});
    }
  } catch {
    /* noop */
  }
}

let storageWorker: Worker | null = null;

/** 在 Worker 中带超时地获取存储占用，避免超大 OPFS 文件下 estimate() 卡住主线程。 */
export async function storageEstimate(): Promise<{ usage: number; quota: number }> {
  if (!navigator.storage?.estimate) return { usage: 0, quota: 0 };
  try {
    if (!storageWorker) {
      storageWorker = new Worker(new URL("../workers/storage.worker.ts", import.meta.url), { type: "module" });
    }
    const w = storageWorker;
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        w.removeEventListener("message", onMessage);
        w.terminate();
        storageWorker = null;
        resolve({ usage: 0, quota: 0 });
      }, 3000);
      const onMessage = (ev: MessageEvent) => {
        clearTimeout(timer);
        w.removeEventListener("message", onMessage);
        resolve({ usage: ev.data?.usage ?? 0, quota: ev.data?.quota ?? 0 });
      };
      w.addEventListener("message", onMessage);
      w.postMessage(null);
    });
  } catch {
    return { usage: 0, quota: 0 };
  }
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}
