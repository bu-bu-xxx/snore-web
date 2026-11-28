import * as tus from "tus-js-client";
import type { EventItem, JobInfo, ReportData } from "./types";

const json = async (r: Response) => {
  if (!r.ok) {
    let msg = `请求失败（${r.status}）`;
    try {
      const d = await r.json();
      if (d && (d.detail || d.message)) msg = d.detail || d.message;
    } catch {
      /* ignore */
    }
    const err = new Error(msg) as Error & { status: number };
    err.status = r.status;
    throw err;
  }
  return r.json();
};

export const isAuthError = (e: unknown): boolean =>
  !!e && typeof e === "object" && (e as { status?: number }).status === 401;

export const api = {
  getConfig: () => fetch("/api/config").then(json),
  getHistory: () => fetch("/api/history").then(json),
  createJob: (uploadId: string, params: Record<string, unknown>) =>
    fetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ upload_id: uploadId, params }),
    }).then(json),
  getJob: (id: string) => fetch(`/api/jobs/${id}`).then(json) as Promise<JobInfo>,
  cancelJob: (id: string) => fetch(`/api/jobs/${id}/cancel`, { method: "POST" }).then(json),
  retryJob: (id: string) => fetch(`/api/jobs/${id}/retry`, { method: "POST" }).then(json),
  getReport: (id: string) => fetch(`/api/jobs/${id}/report`).then(json) as Promise<ReportData>,
  getEvents: (id: string, offset = 0, limit = 500) =>
    fetch(`/api/jobs/${id}/events?offset=${offset}&limit=${limit}`).then(json) as Promise<{
      total: number;
      events: EventItem[];
    }>,
  setReview: (jobId: string, eventId: number, review: "是" | "不是" | "不确定") =>
    fetch(`/api/jobs/${jobId}/events/${eventId}/review`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ review }),
    }).then(json),
  deleteJob: (id: string) => fetch(`/api/jobs/${id}`, { method: "DELETE" }).then(json),
  recalc: (jobId: string, tier: string) =>
    fetch(`/api/jobs/${jobId}/recalc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tier }),
    }).then(json),
  auth: (password: string) =>
    fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    }).then(json),
  clipUrl: (jobId: string, clipId: number) => `/api/jobs/${jobId}/clips/${clipId}`,
};

export interface TusHandles {
  upload: tus.Upload;
  id: string;
}

/** tus 断点续传上传；onProgress(pct)，onDone(uploadId)，onError(msg)。 */
export function startTusUpload(
  file: File,
  resumeUrl: string | null,
  onProgress: (pct: number, uploaded: number, total: number) => void,
  onDone: (uploadId: string) => void,
  onError: (msg: string) => void
): TusHandles {
  const upload = new tus.Upload(file, {
    endpoint: "/files/",
    ...(resumeUrl ? { uploadUrl: resumeUrl, resume: true } : {}),
    metadata: { filename: file.name },
    retryDelays: [0, 1000, 3000, 5000],
    chunkSize: 5 * 1024 * 1024,
    onProgress: (sent, total) => {
      const pct = total ? Math.round((sent / total) * 100) : 0;
      onProgress(pct, sent, total);
      localStorage.setItem("snore_upload_url", upload.url || "");
    },
    onSuccess: () => {
      localStorage.removeItem("snore_upload_url");
      const id = (upload.url || "").split("/").pop() || "";
      onDone(id);
    },
    onError: (err) => {
      if (upload.url) localStorage.setItem("snore_upload_url", upload.url);
      onError(err ? String(err) : "网络断开，已暂停");
    },
  });
  upload.start();
  return { upload, id: "" };
}

/** SSE 进度订阅（页面关闭自动断开）。 */
export function subscribeProgress(jobId: string, onMsg: (d: Record<string, unknown>) => void): () => void {
  const es = new EventSource(`/api/jobs/${jobId}/progress`);
  es.onmessage = (e) => {
    try {
      onMsg(JSON.parse(e.data));
    } catch {
      /* ignore */
    }
  };
  return () => es.close();
}
