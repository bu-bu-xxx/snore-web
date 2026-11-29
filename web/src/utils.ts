/** 时长：X 小时 Y 分钟 / X 分钟（0 显示"0 分钟"） */
export function fmtDuration(sec: number): string {
  const total = Math.round(sec / 60);
  if (total <= 0) return "0 分钟";
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h > 0) return `${h} 小时 ${m} 分钟`;
  return `${m} 分钟`;
}

/**
 * 时长人性化（不足 1 分钟按秒显示，避免 10.7 秒被四舍五入成 "0 分钟"）：
 * X 秒 / X 分 Y 秒 / X 小时 Y 分钟
 */
export function fmtDurationHuman(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} 秒`;
  if (s < 3600) {
    const m = Math.floor(s / 60);
    const r = s % 60;
    return r ? `${m} 分 ${r} 秒` : `${m} 分钟`;
  }
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

/** 分布图每根柱代表的时长（用于标题）：30 分钟 / 32 秒 / 1.5 小时 */
export function fmtBucketSpan(sec: number): string {
  if (sec >= 3600) {
    const h = Math.round((sec / 3600) * 10) / 10;
    return `${h} 小时`;
  }
  if (sec >= 60) return `${Math.round(sec / 60)} 分钟`;
  return `${Math.round(sec)} 秒`;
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

/** 检测引擎文案：产品固定用纯模型（A）；其他值仅用于展示历史报告当时用的引擎 */
export const ENGINE_LABELS: Record<string, string> = {
  yamnet: "纯模型（A）",
  yamnet_dsp: "模型 + 低频规则融合（A+B，历史报告）",
  dsp: "仅低频规则（历史报告）",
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

/** hh:mm:ss（四舍五入到秒，用于展示分桶/筛选的起止边界） */
export function fmtClockRound(sec: number): string {
  const s = Math.max(0, Math.round(sec));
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
