/** 主线程分析编排：解码在 Worker，推理/事件/片段/报告在主线程（按窗让出事件循环）。
 *
 * 检查点：每 2000 个窗把分数写入 IndexedDB，并在 job.resumeState 里记录 winDone。
 * 刷新/关闭页面后，用户重新选择同一文件即可从检查点继续。
 */
import type { ReportData } from "../types";
import type { LocalParams } from "./config";
import { paramsSnapshot } from "./config";
import type { DecodeResult } from "../engine/audio/sink";
import { deleteClipDir, deleteTempPcm } from "./opfs";
import { YamnetScorer } from "../engine/yamnet";
import { scorePcmFile, windowCount, type ScoreData } from "../engine/score";
import { detectEvents } from "../engine/events";
import { buildReport, type IntegrityFlag } from "../engine/report";
import { planClips, saveClip } from "../engine/clips";
import {
  deleteClipRows,
  getJob,
  putClip,
  putReport,
  putWindows,
  replaceEvents,
  updateEvent,
  updateJob,
  type ResumeState,
} from "./db";
import { describeError } from "./errors";

function median(arr: Float32Array | number[]): number {
  const a = Array.from(arr).sort((x, y) => x - y);
  if (!a.length) return 0;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

export interface RunnerHandle {
  abort(): void;
}

export interface ResumeInput {
  resumeState: ResumeState;
  data: ScoreData;
}

let active: { jobId: string; controller: AbortController } | null = null;

export function cancelRunner(jobId: string): boolean {
  if (active?.jobId !== jobId) return false;
  active.controller.abort();
  return true;
}

export function isRunnerActive(jobId: string): boolean {
  return active?.jobId === jobId;
}

async function setProgress(jobId: string, stage: number, pct: number, last: { pct: number }) {
  if (pct - last.pct < 1 && pct < 100) return;
  last.pct = pct;
  await updateJob(jobId, { stage, progress: Math.round(pct * 10) / 10 });
}

function resumeStateFor(
  winDone: number,
  totalFrames: number,
  duration: number,
  stage: number,
  dec: DecodeResult
): ResumeState {
  return {
    winDone,
    totalFrames,
    durationSec: duration,
    stage,
    savedAt: Date.now(),
    decode: {
      format: dec.format,
      durationSec: dec.durationSec,
      declaredDurationSec: dec.declaredDurationSec,
      sourceSampleRate: dec.sourceSampleRate,
      sourceChannels: dec.sourceChannels,
      decodeErrors: dec.decodeErrors,
    },
  };
}

export async function runMainAnalysis(
  jobId: string,
  params: LocalParams,
  dec: DecodeResult,
  duration: number,
  totalFrames: number,
  resume?: ResumeInput
): Promise<RunnerHandle> {
  const controller = new AbortController();
  active = { jobId, controller };
  const last = { pct: 0 };
  const nWin = windowCount(totalFrames);
  let startWin = 0;
  let data: ScoreData | undefined;
  if (resume) {
    const rs = resume.resumeState;
    if (rs.totalFrames !== totalFrames) throw new Error("续跑检查点与音频长度不一致");
    if (
      resume.data.scores.length !== nWin ||
      resume.data.rms.length !== nWin ||
      resume.data.peak.length !== nWin
    ) {
      throw new Error("续跑检查点与窗口数量不一致");
    }
    startWin = Math.max(0, Math.min(rs.winDone, nWin));
    data = resume.data;
  }
  try {
    const job = await getJob(jobId);
    if (!job) throw new Error("任务不存在");
    const startPct = startWin >= nWin ? 80 : 20 + (startWin / Math.max(1, nWin)) * 60;
    last.pct = startPct;
    await updateJob(jobId, {
      status: "analyzing",
      stage: 2,
      progress: Math.round(startPct * 10) / 10,
      durationSec: Math.round(duration * 1000) / 1000,
      error: null,
    });

    let scored: ScoreData & { windows: number };
    if (startWin >= nWin && data) {
      scored = { ...data, windows: nWin };
    } else {
      const scorer = new YamnetScorer();
      await scorer.init();
      controller.signal.throwIfAborted();
      const checkpoint = async (winDone: number, cp: ScoreData) => {
        if (winDone >= nWin) return;
        await putWindows({ jobId, scores: cp.scores, rms: cp.rms, peak: cp.peak });
        last.pct = 20 + (winDone / Math.max(1, nWin)) * 60;
        await updateJob(jobId, {
          stage: 2,
          progress: Math.round(last.pct * 10) / 10,
          resumeState: resumeStateFor(winDone, totalFrames, duration, 2, dec),
        });
      };
      scored = await scorePcmFile(
        jobId,
        totalFrames,
        scorer,
        (frac) => {
          void setProgress(jobId, 2, 20 + frac * 60, last);
        },
        controller.signal,
        {
          startWin,
          data,
          onCheckpoint: checkpoint,
        }
      );
    }
    controller.signal.throwIfAborted();
    await putWindows({ jobId, scores: scored.scores, rms: scored.rms, peak: scored.peak });
    last.pct = 80;
    await updateJob(jobId, {
      stage: 2,
      progress: 80,
      resumeState: resumeStateFor(nWin, totalFrames, duration, 3, dec),
    });

    // 片段阶段整体重来：清掉中断前可能只写了一半的片段。
    await deleteClipRows(jobId);
    await deleteClipDir(jobId);

    const events = detectEvents(scored.scores, params.sensitivity);
    const eventItems = events.map((e, i) => ({
      seq: i + 1,
      start_sec: e.start_sec,
      end_sec: e.end_sec,
      peak_score: e.peak,
      review: null as null,
      clip_id: null as number | null,
      clip_start_sec: null as number | null,
      clip_end_sec: null as number | null,
    }));
    const inserted = await replaceEvents(jobId, eventItems);
    await setProgress(jobId, 3, 82, last);

    const plans = planClips(inserted, params.clip_padding_sec, params.clip_merge_gap_sec);
    let savedSec = 0;
    let saveLimited = false;
    const saveLimit = params.clip_save_limit_min > 0 ? params.clip_save_limit_min * 60 : 0;
    for (let i = 0; i < plans.length; i++) {
      controller.signal.throwIfAborted();
      const plan = plans[i];
      if (saveLimit > 0 && savedSec >= saveLimit) {
        saveLimited = true;
        continue;
      }
      await setProgress(jobId, 3, 82 + (i / Math.max(1, plans.length)) * 12, last);
      try {
        const { path } = await saveClip(jobId, i, plan);
        const dur = plan.endSec - plan.startSec;
        const id = await putClip({
          jobId,
          startSec: plan.startSec,
          endSec: plan.endSec,
          durationSec: dur,
          path,
          eventIds: plan.events.map((e) => e.id),
          missing: 0,
        });
        for (const ev of plan.events) {
          await updateEvent(jobId, ev.id, {
            clip_id: id,
            clip_start_sec: plan.startSec,
            clip_end_sec: plan.endSec,
          } as any);
        }
        savedSec += dur;
      } catch (e) {
        console.warn("clip failed", e);
        const id = await putClip({
          jobId,
          startSec: plan.startSec,
          endSec: plan.endSec,
          durationSec: plan.endSec - plan.startSec,
          path: "",
          eventIds: plan.events.map((e) => e.id),
          missing: 1,
        });
        for (const ev of plan.events) {
          await updateEvent(jobId, ev.id, {
            clip_id: id,
            clip_start_sec: plan.startSec,
            clip_end_sec: plan.endSec,
          } as any);
        }
      }
    }
    await setProgress(jobId, 3, 95, last);

    const integrity: IntegrityFlag[] = [];
    if (dec.decodeErrors) integrity.push({ code: "decode_errors", detail: `解码出现 ${dec.decodeErrors} 处错误` });
    if (dec.declaredDurationSec != null && Math.abs(dec.declaredDurationSec - duration) > Math.max(60, duration * 0.01)) {
      integrity.push({ code: "duration_mismatch", detail: "文件声明时长与实际不符" });
    }
    if (scored.rms.length && median(scored.rms) < -60) integrity.push({ code: "low_level", detail: "录音电平过低" });
    if (scored.peak.length) {
      let clipped = 0;
      for (let i = 0; i < scored.peak.length; i++) if (scored.peak[i] > 0.999) clipped++;
      if (clipped / scored.peak.length > 0.001) integrity.push({ code: "clipping", detail: "录音存在削波" });
    }
    if (saveLimited) integrity.push({ code: "save_limit_reached", detail: "录音已按上限停止保存" });

    const report: ReportData = buildReport({
      jobId,
      engine: "yamnet",
      tier: params.sensitivity,
      params: paramsSnapshot(params),
      durationSec: duration,
      windows: scored.windows,
      events,
      integrity,
      savedClipSec: savedSec,
      saveLimited,
      createdAt: Math.floor((job.createdAt || Date.now()) / 1000),
    });
    await putReport(jobId, report);
    await setProgress(jobId, 4, 98, last);
    await updateJob(jobId, {
      status: "done",
      stage: 4,
      progress: 100,
      durationSec: Math.round(duration * 1000) / 1000,
      resumeState: null,
      error: null,
    });
    await deleteTempPcm(jobId).catch(() => {});
  } catch (e) {
    const aborted = controller.signal.aborted;
    if (aborted) {
      await deleteTempPcm(jobId).catch(() => {});
      await updateJob(jobId, {
        status: "canceled",
        error: "已取消",
        resumeState: null,
      }).catch(() => {});
    } else {
      // 保留检查点和临时 PCM，用户可重新选择同一文件继续。
      await updateJob(jobId, {
        status: "paused",
        error: `分析中断：${describeError(e)}。可重新选择同一文件继续。`,
      }).catch(() => {});
    }
    throw e;
  } finally {
    if (active?.jobId === jobId) active = null;
  }
  return { abort: () => controller.abort() };
}
