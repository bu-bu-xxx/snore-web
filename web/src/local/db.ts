/** 浏览器 IndexedDB 存储层：替代原来的 SQLite。 */

import type { EventItem, ReportData } from "../types";

export type JobStatus = "queued" | "analyzing" | "done" | "failed" | "canceled" | "paused";

/** 续跑检查点：已完成的窗口分数 + 解码元信息。 */
export interface ResumeState {
  winDone: number;
  totalFrames: number;
  durationSec: number;
  stage: number;
  savedAt: number;
  decode: {
    format: string;
    durationSec: number;
    declaredDurationSec: number | null;
    sourceSampleRate: number;
    sourceChannels: number;
    decodeErrors: number;
  } | null;
}

export interface JobRow {
  id: string;
  createdAt: number;
  updatedAt: number;
  status: JobStatus;
  stage: number;
  progress: number;
  filename: string;
  sizeBytes: number;
  /** 原文件的 lastModified，用于续跑时校验是同一个文件。 */
  lastModified: number;
  durationSec: number | null;
  params: Record<string, unknown>;
  engine: string;
  tier: string;
  error: string | null;
  originalKept: boolean;
  resumeState?: ResumeState | null;
}

export interface ClipRow {
  id: number;
  jobId: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  path: string;
  eventIds: number[];
  missing: number;
}

export interface WindowsRow {
  jobId: string;
  scores: Float32Array;
  rms: Float32Array;
  peak?: Float32Array;
}

const DB_NAME = "snore-local";
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("jobs")) {
        const s = db.createObjectStore("jobs", { keyPath: "id" });
        s.createIndex("createdAt", "createdAt");
      }
      if (!db.objectStoreNames.contains("reports")) db.createObjectStore("reports", { keyPath: "jobId" });
      if (!db.objectStoreNames.contains("events")) {
        const s = db.createObjectStore("events", { keyPath: "id", autoIncrement: true });
        s.createIndex("jobId", "jobId");
      }
      if (!db.objectStoreNames.contains("windows")) db.createObjectStore("windows", { keyPath: "jobId" });
      if (!db.objectStoreNames.contains("clips")) {
        const s = db.createObjectStore("clips", { keyPath: "id", autoIncrement: true });
        s.createIndex("jobId", "jobId");
      }
      if (!db.objectStoreNames.contains("settings")) db.createObjectStore("settings", { keyPath: "key" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function reqToPromise<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function store(name: string, mode: IDBTransactionMode = "readonly"): Promise<IDBObjectStore> {
  const db = await open();
  return db.transaction(name, mode).objectStore(name);
}

export async function getJob(id: string): Promise<JobRow | null> {
  const s = await store("jobs");
  return (await reqToPromise(s.get(id))) ?? null;
}

export async function putJob(job: JobRow): Promise<void> {
  const db = await open();
  const tx = db.transaction("jobs", "readwrite");
  tx.objectStore("jobs").put(job);
  await txDone(tx);
}

export async function updateJob(id: string, patch: Partial<JobRow>): Promise<JobRow | null> {
  const db = await open();
  const tx = db.transaction("jobs", "readwrite");
  const s = tx.objectStore("jobs");
  const cur = (await reqToPromise(s.get(id))) as JobRow | undefined;
  if (!cur) {
    await txDone(tx);
    return null;
  }
  const next = { ...cur, ...patch, updatedAt: Date.now() };
  s.put(next);
  await txDone(tx);
  return next;
}

export async function listJobs(): Promise<JobRow[]> {
  const db = await open();
  const tx = db.transaction("jobs", "readonly");
  const rows = (await reqToPromise(tx.objectStore("jobs").getAll())) as JobRow[];
  await txDone(tx);
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteJobRow(id: string): Promise<void> {
  const db = await open();
  const tx = db.transaction(["jobs", "reports", "events", "windows", "clips"], "readwrite");
  tx.objectStore("jobs").delete(id);
  tx.objectStore("reports").delete(id);
  tx.objectStore("windows").delete(id);
  for (const name of ["events", "clips"]) {
    const idx = tx.objectStore(name).index("jobId");
    const keys = await reqToPromise(idx.getAllKeys(id));
    for (const key of keys) tx.objectStore(name).delete(key);
  }
  await txDone(tx);
}

export async function putReport(jobId: string, report: ReportData): Promise<void> {
  const db = await open();
  const tx = db.transaction("reports", "readwrite");
  tx.objectStore("reports").put({ jobId, report });
  await txDone(tx);
}

export async function getReport(jobId: string): Promise<ReportData | null> {
  const s = await store("reports");
  const row = (await reqToPromise(s.get(jobId))) as { jobId: string; report: ReportData } | undefined;
  return row?.report ?? null;
}

export async function putWindows(row: WindowsRow): Promise<void> {
  const db = await open();
  const tx = db.transaction("windows", "readwrite");
  tx.objectStore("windows").put(row);
  await txDone(tx);
}

export async function getWindows(jobId: string): Promise<WindowsRow | null> {
  const s = await store("windows");
  return (await reqToPromise(s.get(jobId))) ?? null;
}

export async function deleteWindows(jobId: string): Promise<void> {
  const db = await open();
  const tx = db.transaction("windows", "readwrite");
  tx.objectStore("windows").delete(jobId);
  await txDone(tx);
}

export async function replaceEvents(jobId: string, events: Omit<EventItem, "id">[]): Promise<EventItem[]> {
  const db = await open();
  const tx = db.transaction("events", "readwrite");
  const s = tx.objectStore("events");
  const idx = s.index("jobId");
  const oldKeys = await reqToPromise(idx.getAllKeys(jobId));
  for (const key of oldKeys) s.delete(key);
  const out: EventItem[] = [];
  for (const ev of events) {
    const id = (await reqToPromise(s.add({ ...ev, jobId }))) as number;
    out.push({ ...ev, id } as EventItem);
  }
  await txDone(tx);
  return out;
}

export async function listEvents(jobId: string, offset = 0, limit = 100000): Promise<EventItem[]> {
  const s = await store("events");
  const rows = (await reqToPromise(s.index("jobId").getAll(jobId))) as EventItem[];
  rows.sort((a, b) => a.seq - b.seq);
  return rows.slice(offset, offset + limit);
}

export async function countEvents(jobId: string): Promise<number> {
  const s = await store("events");
  return reqToPromise(s.index("jobId").count(jobId));
}

export async function updateEvent(jobId: string, eventId: number, patch: Partial<EventItem>): Promise<void> {
  const db = await open();
  const tx = db.transaction("events", "readwrite");
  const s = tx.objectStore("events");
  const cur = (await reqToPromise(s.get(eventId))) as EventItem | undefined;
  if (cur) s.put({ ...cur, ...patch });
  await txDone(tx);
}

export async function putClip(clip: Omit<ClipRow, "id">): Promise<number> {
  const db = await open();
  const tx = db.transaction("clips", "readwrite");
  const id = (await reqToPromise(tx.objectStore("clips").add(clip))) as number;
  await txDone(tx);
  return id;
}

export async function listClips(jobId: string): Promise<ClipRow[]> {
  const s = await store("clips");
  return (await reqToPromise(s.index("jobId").getAll(jobId))) as ClipRow[];
}

/** 只清片段行（保留事件），用于片段阶段整体重来。 */
export async function deleteClipRows(jobId: string): Promise<void> {
  const db = await open();
  const tx = db.transaction("clips", "readwrite");
  const idx = tx.objectStore("clips").index("jobId");
  const keys = await reqToPromise(idx.getAllKeys(jobId));
  for (const key of keys) tx.objectStore("clips").delete(key);
  await txDone(tx);
}

export async function getClip(clipId: number): Promise<ClipRow | null> {
  const s = await store("clips");
  return (await reqToPromise(s.get(clipId))) ?? null;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  const db = await open();
  const tx = db.transaction("meta", "readwrite");
  tx.objectStore("meta").put({ key, value });
  await txDone(tx);
}

export async function getMeta<T = unknown>(key: string): Promise<T | null> {
  const s = await store("meta");
  const row = (await reqToPromise(s.get(key))) as { key: string; value: T } | undefined;
  return row?.value ?? null;
}

export async function clearAllData(): Promise<void> {
  const db = await open();
  const names = ["jobs", "reports", "events", "windows", "clips", "settings", "meta"];
  const tx = db.transaction(names, "readwrite");
  for (const n of names) tx.objectStore(n).clear();
  await txDone(tx);
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}
