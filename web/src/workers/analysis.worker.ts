/// <reference lib="webworker" />
import { createPcmWriter, deleteTempPcm } from "../local/opfs";
import { decodeAudioFile } from "../engine/audio/decode";
import { PcmSink } from "../engine/audio/sink";
import { getJob, updateJob } from "../local/db";
import { describeError } from "../local/errors";
import { MAX_DURATION_SEC, MIN_DURATION_SEC } from "../engine/constants";

const post = (msg: Record<string, unknown>) => (self as unknown as Worker).postMessage(msg);
let aborter: AbortController | null = null;

async function run(jobId: string, file: File) {
  await updateJob(jobId, { status: "analyzing", stage: 1, progress: 1, error: null });
  post({ type: "progress", stage: 1, progress: 1 });
  const writer = await createPcmWriter(jobId);
  const sink = new PcmSink(writer);
  let dec;
  try {
    dec = await decodeAudioFile(
      file,
      sink,
      (frac) => {
        const pct = 1 + frac * 19;
        void updateJob(jobId, { stage: 1, progress: Math.round(pct * 10) / 10 });
        post({ type: "progress", stage: 1, progress: pct });
      },
      aborter!.signal
    );
  } finally {
    await writer.close().catch(() => {});
  }
  const duration = writer.frames / 16000;
  if (duration < MIN_DURATION_SEC) {
    const shown = duration < 60 ? "不足 1" : String(Math.round(duration / 60));
    throw new Error(`录音只有 ${shown} 分钟，太短，无法分析（至少 ${Math.round(MIN_DURATION_SEC / 60)} 分钟）`);
  }
  if (duration > MAX_DURATION_SEC) throw new Error("录音超过 14 小时上限");
  await updateJob(jobId, { durationSec: Math.round(duration * 1000) / 1000, stage: 1, progress: 20 });
  post({ type: "decoded", jobId, duration, totalFrames: writer.frames, decode: dec });
}

self.onmessage = (ev: MessageEvent) => {
  const msg = ev.data;
  if (msg?.type === "cancel") {
    aborter?.abort();
    return;
  }
  if (msg?.type !== "start") return;
  aborter = new AbortController();
  run(msg.jobId, msg.file)
    .catch(async (e) => {
      const aborted = aborter?.signal.aborted;
      const row = await getJob(msg.jobId).catch(() => null);
      const resumable = Boolean(row?.resumeState);
      const message = aborted ? "已取消" : describeError(e);
      const status = aborted ? "canceled" : resumable ? "paused" : "failed";
      await updateJob(msg.jobId, {
        status,
        error: aborted ? "已取消" : resumable ? `分析中断：${message}。可重新选择同一文件继续。` : message,
      }).catch(() => {});
      if (aborted) await deleteTempPcm(msg.jobId).catch(() => {});
      post({ type: aborted ? "canceled" : "error", message, resumable });
    })
    .finally(() => {
      aborter = null;
    });
};
