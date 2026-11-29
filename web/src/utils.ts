/** 时长：X 小时 Y 分钟 / X 分钟（0 显示"0 分钟"） */
export function fmtDuration(sec: number): string {
  const total = Math.round(sec / 60);
  if (total <= 0) return "0 分钟";
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h > 0) return `${h} 小时 ${m} 分钟`;
  return `${m} 分钟`;
}

/** 分钟数展示：不限（0）/ X 分钟 / X 小时 / X 小时 Y 分钟（用于配置里的时长上下限） */
export function fmtMinutes(min: number, zeroText = "不限"): string {
  const total = Math.round(min);
  if (!total || total <= 0) return zeroText;
  if (total < 60) return `${total} 分钟`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

/** 检测引擎文案（A/B 对照用；值来自部署者配置 detection_engine） */
export const ENGINE_LABELS: Record<string, string> = {
  yamnet: "纯模型（A）",
  yamnet_dsp: "模型 + 低频规则融合（A+B）",
  dsp: "仅低频规则",
};

export function fmtEngine(engine: string | null | undefined): string {
  return ENGINE_LABELS[engine || ""] ?? String(engine ?? "—");
}

/** hh:mm:ss（录音内时间） */
export function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

/** 事件区间文案：22:47:12 – 22:47:31，19 秒 */
export function fmtRange(start: number, end: number): string {
  return `${fmtClock(start)} – ${fmtClock(end)}，${Math.round(end - start)} 秒`;
}

export function fmtBytes(b: number): string {
  if (b >= 1024 * 1024 * 1024) return `${(b / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (b >= 1024 * 1024) return `${(b / 1024 / 1024).toFixed(1)} MB`;
  return `${(b / 1024).toFixed(0)} KB`;
}

/** 上传时间：11 月 27 日 06:52 */
export function fmtDate(ts: number): string {
  const d = new Date(ts * 1000);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${hh}:${mm}`;
}

/** 占比：14.7%（保留 1 位小数） */
export function fmtRatio(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}
