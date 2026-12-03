/** 浏览器本地“API”：页面通过它与 IndexedDB / OPFS / Worker 交互，替代原来的 HTTP API。 */

import type { EventItem, JobInfo, ReportData } from "../types";
import type { LocalParams } from "./config";
import { DEFAULT_CONFIG, clampParams, loadLocalConfig, paramsSnapshot } from "./config";
import {
  deleteClipRows,
  deleteJobRow,
  deleteWindows,
  getJob,
  getReport,
  getWindows,
  listClips,
  listEvents,
  listJobs,
  putReport,
  putJob,
  replaceEvents,
  updateEvent,
  updateJob,
  getMeta,
  setMeta,
  type JobRow,
  type ClipRow,
  type ResumeState,
} from "./db";
import {
  cleanupTempFiles,
  deleteClipDir,
  deleteJobFiles,
  deleteTempPcm,
  pcmFrames,
  readClipBlob,
  requestPersistentStorage,
  storageEstimate,
} from "./opfs";
import { detectEvents } from "../engine/events";
import { buildReport } from "../engine/report";
import { MAX_FILE_BYTES } from "../engine/constants";
import type { DecodeResult } from "../engine/audio/sink";
import { windowCount } from "../engine/score";
import { runMainAnalysis, cancelRunner, isRunnerActive, type ResumeInput } from "./runner";
import { describeError, isAbortError } from "./errors";

const WORKERS = new Map<string, Worker>();
const PENDING_RESUME = new Map<string, ResumeState>();
let bootstrapPromise: Promise<void> | null = null;

function jobToInfo(j: JobRow): JobInfo {
  return {
    id: j.id,
    status: (j.status === "paused" ? "paused" : j.status) as JobInfo["status"],
    stage: j.stage,
    progress: j.progress,
    filename: j.filename,
    size_bytes: j.sizeBytes,
    duration_sec: j.durationSec,
    created_at: j.createdAt / 1000,
    error: j.error,
    resumable: Boolean(j.resumeState || j.status === "paused" || j.status === "failed"),
    interrupted: j.status === "paused",
  };
}

/** 启动时只执行一次：恢复被中断的任务、申请持久化存储、清理孤儿临时文件与过期记录。 */
export function ensureBootstrapped(): Promise<void> {
  if (!bootstrapPromise) bootstrapPromise = bootstrap();
  return bootstrapPromise;
}

async function bootstrap(): Promise<void> {
  void requestPersistentStorage();
  const jobs = await listJobs();
  for (const j of jobs) {
    if (j.status === "queued" || j.status === "analyzing") {
      const rs = j.resumeState ?? null;
      const resumable = Boolean(rs && rs.totalFrames > 0);
      await updateJob(j.id, {
        status: resumable ? "paused" : "failed",
        error: resumable ? "上次分析被中断，可重新选择同一文件继续。" : "上次分析被中断，请重新选择文件开始。",
      }).catch(() => {});
    }
  }
  const keep = new Set(
    (await listJobs())
      .filter((j) => j.status === "paused" && j.resumeState)
      .map((j) => j.id)
  );
  await cleanupTempFiles(keep).catch(() => {});
  await runRetentionCleanup().catch(() => {});
}

function startWorker(jobId: string, file: File, params: LocalParams) {
  const worker = new Worker(new URL("../workers/analysis.worker.ts", import.meta.url), { type: "module" });
  WORKERS.set(jobId, worker);
  worker.onmessage = (ev) => {
    const msg = ev.data;
    if (msg?.type === "decoded") {
      worker.terminate();
      WORKERS.delete(jobId);
      const pending = PENDING_RESUME.get(jobId) ?? null;
      PENDING_RESUME.delete(jobId);
      void finishDecode(jobId, params, msg, pending).catch((e) => {
        if (!isAbortError(e)) console.error("main analysis failed", e);
      });
      return;
    }
    if (msg?.type === "error" || msg?.type === "canceled") {
      worker.terminate();
      WORKERS.delete(jobId);
    }
  };
  worker.onerror = (ev) => {
    console.error("analysis worker error", ev);
    void updateJob(jobId, { status: "failed", error: ev.message || "分析进程异常" });
    worker.terminate();
    WORKERS.delete(jobId);
  };
  worker.postMessage({ type: "start", jobId, file, params });
}

async function finishDecode(
  jobId: string,
  params: LocalParams,
  msg: { totalFrames: number; duration: number; decode: DecodeResult },
  pending: ResumeState | null
) {
  const totalFrames = msg.totalFrames;
  const duration = msg.duration;
  let resume: ResumeInput | undefined;
  if (pending && pending.totalFrames === totalFrames && pending.totalFrames > 0) {
    const win = await getWindows(jobId).catch(() => null);
    const nWin = windowCount(totalFrames);
    if (win && win.scores.length === nWin && win.rms.length === nWin && win.peak.length === nWin) {
      resume = {
        resumeState: pending,
        data: { scores: win.scores, rms: win.rms, peak: win.peak },
      };
    }
  }
  if (!resume) {
    await deleteWindows(jobId).catch(() => {});
    if (pending) await updateJob(jobId, { resumeState: null }).catch(() => {});
  }
  await updateJob(jobId, { durationSec: duration }).catch(() => {});
  await runMainAnalysis(jobId, params, msg.decode, duration, totalFrames, resume).catch((e) => {
    if (!isAbortError(e)) console.error("main analysis failed", e);
  });
}

export const api = {
  ensureBootstrapped,

  async getConfig(): Promise<Record<string, { value: string | number | boolean; locked: boolean }>> {
    await ensureBootstrapped();
    return loadLocalConfig();
  },

  async getHistory(): Promise<{
    retention_days: number;
    disk_used_bytes: number;
    quota_bytes: number;
    jobs: Array<Record<string, unknown>>;
    last_retention_cleanup?: { count: number; at: number };
  }> {
    await ensureBootstrapped();
    const jobs = await listJobs();
    const out = [];
    for (const j of jobs) {
      const events = await listEvents(j.id, 0, 100000);
      const flags = await getMeta<number>(`integrity:${j.id}`);
      out.push({
        ...jobToInfo(j),
        event_count: events.length,
        event_total_sec: events.reduce((s, e) => s + (e.end_sec - e.start_sec), 0),
        integrity_count: flags ?? 0,
        resumable: Boolean(j.resumeState),
      });
    }
    const est = await storageEstimate();
    const cleanup = await getMeta<{ count: number; at: number }>("last_retention_cleanup");
    return {
      retention_days: Number(DEFAULT_CONFIG.retention_days),
      disk_used_bytes: est.usage,
      quota_bytes: est.quota,
      jobs: out,
      ...(cleanup ? { last_retention_cleanup: cleanup } : {}),
    };
  },

  async createJob(file: File, params: Partial<LocalParams>): Promise<{ job_id: string }> {
    await ensureBootstrapped();
    if (file.size > MAX_FILE_BYTES) {
      throw new Error(`文件超过 ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB 上限`);
    }
    const p = clampParams(params);
    const id = crypto.randomUUID();
    const now = Date.now();
    const row: JobRow = {
      id,
      createdAt: now,
      updatedAt: now,
      status: "queued",
      stage: 0,
      progress: 0,
      filename: file.name,
      sizeBytes: file.size,
      lastModified: file.lastModified,
      durationSec: null,
      params: { ...p },
      engine: "yamnet",
      tier: p.sensitivity,
      error: null,
      originalKept: false,
      resumeState: null,
    };
    await putJob(row);
    startWorker(id, file, p);
    return { job_id: id };
  },

  /** 刷新/中断后续跑：要求重新选择同一文件（用文件名+大小+lastModified 校验）。 */
  async resumeJob(jobId: string, file: File): Promise<{ ok: boolean; mode: "resume" | "decode" }> {
    await ensureBootstrapped();
    const row = await getJob(jobId);
    if (!row) throw new Error("作业不存在或已删除");
    if (row.status === "done") throw new Error("该任务已完成");
    if (WORKERS.has(jobId) || isRunnerActive(jobId)) throw new Error("分析仍在进行中");
    if (file.name !== row.filename || file.size !== row.sizeBytes) {
      throw new Error(`请选择与上次相同的文件：${row.filename}（${row.sizeBytes} 字节）`);
    }
    if (row.lastModified && file.lastModified && file.lastModified !== row.lastModified) {
      throw new Error("文件修改时间与上次不一致，请选择原来的录音文件");
    }
    const params = clampParams(row.params as Partial<LocalParams>);
    const rs = row.resumeState ?? null;
    await updateJob(jobId, { status: "analyzing", error: null, stage: rs?.stage ?? 1 });
    if (!rs || rs.totalFrames <= 0) {
      // 中断在解码阶段，重新解码、从头分析。
      PENDING_RESUME.delete(jobId);
      await deleteWindows(jobId).catch(() => {});
      await deleteTempPcm(jobId).catch(() => {});
      await updateJob(jobId, { resumeState: null, stage: 1, progress: 1, durationSec: null });
      startWorker(jobId, file, params);
      return { ok: true, mode: "decode" };
    }
    const frames = await pcmFrames(jobId);
    const nWin = windowCount(rs.totalFrames);
    if (frames >= rs.totalFrames && rs.decode) {
      const win = await getWindows(jobId).catch(() => null);
      if (win && win.scores.length === nWin && win.rms.length === nWin && win.peak.length === nWin) {
        void runMainAnalysis(
          jobId,
          params,
          rs.decode as DecodeResult,
          rs.durationSec || rs.totalFrames / 16000,
          rs.totalFrames,
          { resumeState: rs, data: { scores: win.scores, rms: win.rms, peak: win.peak } }
        ).catch((e) => { if (!isAbortError(e)) console.error("resume failed", e); });
        return { ok: true, mode: "resume" };
      }
    }
    // 临时 PCM 或分数缓存丢失：重新解码，再从检查点继续识别。
    PENDING_RESUME.set(jobId, rs);
    startWorker(jobId, file, params);
    return { ok: true, mode: "decode" };
  },

  async getJob(id: string): Promise<JobInfo> {
    await ensureBootstrapped();
    const row = await getJob(id);
    if (!row) throw new Error("作业不存在或已删除");
    return jobToInfo(row);
  },

  async cancelJob(id: string): Promise<{ ok: boolean }> {
    const w = WORKERS.get(id);
    if (w) {
      w.postMessage({ type: "cancel" });
      w.terminate();
      WORKERS.delete(id);
    }
    PENDING_RESUME.delete(id);
    cancelRunner(id);
    const row = await getJob(id);
    if (!row) return { ok: false };
    if (["done", "canceled"].includes(row.status) && !row.resumeState) return { ok: false };
    await deleteTempPcm(id).catch(() => {});
    await deleteWindows(id).catch(() => {});
    await deleteClipRows(id).catch(() => {});
    await deleteClipDir(id).catch(() => {});
    await updateJob(id, { status: "canceled", error: "已取消", resumeState: null });
    return { ok: true };
  },

  async retryJob(_id: string): Promise<{ ok: boolean; reason?: string }> {
    return { ok: false, reason: "请重新选择同一个录音文件后再继续" };
  },

  async getReport(id: string): Promise<ReportData> {
    const r = await getReport(id);
    if (!r) throw new Error("这条记录已删除或尚未完成");
    return r;
  },

  async getEvents(id: string, offset = 0, limit = 500): Promise<{ total: number; events: EventItem[] }> {
    const all = await listEvents(id, 0, 1000000);
    const clips = new Map((await listClips(id)).map((c) => [c.id, c]));
    const events = all.slice(offset, offset + limit).map((e) => {
      const clip = e.clip_id ? clips.get(e.clip_id) : null;
      return {
        ...e,
        clip_missing: clip?.missing ?? 0,
        clip_start_sec: clip?.startSec ?? null,
        clip_end_sec: clip?.endSec ?? null,
      };
    });
    return { total: all.length, events };
  },

  async setReview(jobId: string, eventId: number, review: "是" | "不是" | "不确定"): Promise<{ ok: boolean }> {
    await updateEvent(jobId, eventId, { review } as Partial<EventItem>);
    return { ok: true };
  },

  async deleteJob(id: string): Promise<{ ok: boolean }> {
    const w = WORKERS.get(id);
    if (w) {
      w.postMessage({ type: "cancel" });
      w.terminate();
      WORKERS.delete(id);
    }
    PENDING_RESUME.delete(id);
    cancelRunner(id);
    await deleteJobRow(id);
    await deleteJobFiles(id);
    return { ok: true };
  },

  async recalc(jobId: string, tier: "low" | "standard" | "high"): Promise<{ ok: boolean }> {
    const row = await getJob(jobId);
    const oldReport = await getReport(jobId);
    const windows = await getWindows(jobId);
    if (!row || !oldReport || !windows) throw new Error("记录不存在或缺少窗口分数缓存");
    const events = detectEvents(windows.scores, tier);
    const clips = await listClips(jobId);
    const oldEvents = await listEvents(jobId, 0, 1000000);
    const iou = (a0: number, a1: number, b0: number, b1: number) => {
      const inter = Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
      const union = Math.max(a1, b1) - Math.min(a0, b0);
      return union > 0 ? inter / union : 0;
    };
    const inserted = await replaceEvents(
      jobId,
      events.map((e, i) => {
        // 复核继承：与新事件 IoU ≥0.5 的旧事件保留复核结论。
        let review: "是" | "不是" | "不确定" | null = null;
        let bestIou = 0;
        for (const old of oldEvents) {
          if (!old.review) continue;
          const v = iou(e.start_sec, e.end_sec, old.start_sec, old.end_sec);
          if (v >= 0.5 && v > bestIou) {
            bestIou = v;
            review = old.review;
          }
        }
        return {
          seq: i + 1,
          start_sec: e.start_sec,
          end_sec: e.end_sec,
          peak_score: e.peak,
          review,
          clip_id: null,
          clip_start_sec: null,
          clip_end_sec: null,
        };
      })
    );
    for (const ev of inserted) {
      let best: ClipRow | null = null;
      let bestOverlap = 0;
      for (const c of clips) {
        const ov = Math.max(0, Math.min(ev.end_sec, c.endSec) - Math.max(ev.start_sec, c.startSec));
        if (ov > bestOverlap) {
          best = c;
          bestOverlap = ov;
        }
      }
      if (best) {
        await updateEvent(jobId, ev.id, {
          clip_id: best.id,
          clip_start_sec: best.startSec,
          clip_end_sec: best.endSec,
        } as any);
      }
    }
    const report = buildReport({
      jobId,
      engine: "yamnet",
      tier,
      params: {
        ...oldReport.params,
        sensitivity: { value: tier, flag: "user", locked: false },
      } as any,
      durationSec: oldReport.duration_sec,
      windows: oldReport.windows,
      events,
      integrity: oldReport.integrity.map((f) => ({ code: f.code, detail: f.detail })),
      savedClipSec: oldReport.cards.saved_clip_sec,
      saveLimited: oldReport.cards.save_limited,
      createdAt: oldReport.created_at,
    });
    report.recalc = {
      note: "已按新参数重新整理事件（未重新分析音频）",
      prev: { tier: oldReport.tier, event_count: oldReport.cards.event_count, total_event_sec: oldReport.cards.total_event_sec },
      now: { tier, event_count: events.length, total_event_sec: events.reduce((s, e) => s + e.duration_sec, 0) },
    };
    await putReport(jobId, report);
    await updateJob(jobId, { tier, params: { ...(row.params as object), sensitivity: tier } });
    return { ok: true };
  },

  async clipUrl(jobId: string, clipId: number): Promise<string> {
    const clip = (await listClips(jobId)).find((c) => c.id === clipId);
    if (!clip?.path) throw new Error("该片段未保存成功");
    const blob = await readClipBlob(jobId, clip.path);
    if (!blob) throw new Error("片段文件不存在");
    return URL.createObjectURL(blob);
  },

  async downloadReport(jobId: string): Promise<void> {
    const r = await getReport(jobId);
    if (!r) throw new Error("报告不存在");
    download(new Blob([JSON.stringify(r, null, 2)], { type: "application/json" }), `snore-report-${jobId.slice(0, 8)}.json`);
  },

  async downloadCsv(jobId: string): Promise<void> {
    const events = await listEvents(jobId, 0, 1000000);
    const lines = ["序号,开始(秒),结束(秒),时长(秒),峰值分数,是否已保存片段,复核状态"];
    for (const e of events) {
      lines.push(
        [e.seq, e.start_sec.toFixed(3), e.end_sec.toFixed(3), (e.end_sec - e.start_sec).toFixed(3), e.peak_score.toFixed(4), e.clip_id ? "是" : "否", e.review ?? ""].join(",")
      );
    }
    download(new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" }), `snore-events-${jobId.slice(0, 8)}.csv`);
  },

  /** 备份所有已完成记录（报告+事件+复核）；片段是二进制，不包含在 JSON 备份里。 */
  async exportBackup(): Promise<void> {
    const jobs = await listJobs();
    const items = [];
    for (const j of jobs) {
      if (j.status !== "done") continue;
      const report = await getReport(j.id);
      if (!report) continue;
      const events = await listEvents(j.id, 0, 1000000);
      items.push({
        job: {
          filename: j.filename,
          size_bytes: j.sizeBytes,
          created_at: j.createdAt / 1000,
          params: j.params,
          tier: j.tier,
        },
        report,
        events: events.map((e) => ({
          seq: e.seq,
          start_sec: e.start_sec,
          end_sec: e.end_sec,
          peak_score: e.peak_score,
          review: e.review,
        })),
      });
    }
    const data = {
      app: "snore-web",
      schema: 1,
      exported_at: new Date().toISOString(),
      note: "此备份含报告与事件；音频片段不包含在内。",
      jobs: items,
    };
    download(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), `snore-backup-${dateTag()}.json`);
  },

  async importBackup(file: File): Promise<{ imported: number }> {
    await ensureBootstrapped();
    let data: any;
    try {
      data = JSON.parse(await file.text());
    } catch {
      throw new Error("备份文件不是有效的 JSON");
    }
    if (data?.app !== "snore-web" || !Array.isArray(data.jobs)) {
      throw new Error("不是本应用导出的备份文件");
    }
    let imported = 0;
    for (const item of data.jobs) {
      const report = item?.report;
      if (!report) continue;
      const id = crypto.randomUUID();
      const createdSec = Number(report.created_at) || Math.floor(Date.now() / 1000);
      const old = item.job ?? {};
      const row: JobRow = {
        id,
        createdAt: Math.round(createdSec * 1000),
        updatedAt: Date.now(),
        status: "done",
        stage: 4,
        progress: 100,
        filename: String(old.filename ?? "导入的记录"),
        sizeBytes: Number(old.size_bytes) || 0,
        lastModified: 0,
        durationSec: Number(report.duration_sec) || null,
        params: (report.params as Record<string, unknown>) ?? {},
        engine: String(report.engine ?? "yamnet"),
        tier: String(report.tier ?? "standard"),
        error: null,
        originalKept: false,
        resumeState: null,
      };
      await putJob(row);
      const srcEvents = Array.isArray(item.events) ? item.events : [];
      await replaceEvents(
        id,
        srcEvents.map((e: any, i: number) => ({
          seq: Number(e.seq) || i + 1,
          start_sec: Number(e.start_sec) || 0,
          end_sec: Number(e.end_sec) || 0,
          peak_score: Number(e.peak_score) || 0,
          review: e.review ?? null,
          clip_id: null,
          clip_start_sec: null,
          clip_end_sec: null,
        }))
      );
      const reportCopy: ReportData = {
        ...report,
        job_id: id,
        original_available: false,
        integrity: Array.isArray(report.integrity)
          ? report.integrity.map((f: any, i: number) => ({ id: i + 1, code: String(f.code ?? ""), detail: String(f.detail ?? "") }))
          : [],
      };
      await putReport(id, reportCopy);
      imported++;
    }
    return { imported };
  },

  async auth(_password: string): Promise<{ ok: boolean }> {
    return { ok: true };
  },
};

export function isAuthError(_e: unknown): boolean {
  return false;
}

function dateTag(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function runRetentionCleanup(): Promise<void> {
  const days = Number(DEFAULT_CONFIG.retention_days);
  if (!days || days <= 0) return;
  const cutoff = Date.now() - days * 86400_000;
  const jobs = await listJobs();
  const expired = jobs.filter((j) => j.createdAt < cutoff && ["done", "failed", "canceled"].includes(j.status));
  for (const j of expired) {
    await deleteJobRow(j.id);
    await deleteJobFiles(j.id);
  }
  if (expired.length) await setMeta("last_retention_cleanup", { count: expired.length, at: Date.now() });
}

export { paramsSnapshot };

