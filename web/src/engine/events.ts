import { HOP_SEC } from "./constants";

/** 灵敏度档位（Snoring 分数阈值，沿用 Python 端初始值）。 */
export const TIERS: Record<string, { start: number; end: number }> = {
  low: { start: 0.45, end: 0.25 },
  standard: { start: 0.3, end: 0.15 },
  high: { start: 0.2, end: 0.1 },
};

export const SMOOTH_WINDOWS = 3;
export const END_CONSECUTIVE_HITS = 2;
export const MIN_EVENT_WINDOWS = 1;

export interface EngineEvent {
  start_win: number;
  end_win: number;
  peak: number;
  peak_win: number;
  start_sec: number;
  end_sec: number;
  duration_sec: number;
}

export function detectEvents(
  scores: ArrayLike<number>,
  tier = "standard",
  smooth = SMOOTH_WINDOWS,
  endHits = END_CONSECUTIVE_HITS,
  minWindows = MIN_EVENT_WINDOWS
): EngineEvent[] {
  const th = TIERS[tier];
  if (!th) throw new Error(`未知灵敏度档位: ${tier}`);
  const n = scores.length;
  if (n === 0) return [];

  // scipy.signal.medfilt(kernel=3) 使用零填充；这里保持一致，便于和 Python 结果对齐。
  const s = new Float64Array(n);
  if (smooth && smooth > 1 && n >= smooth) {
    const half = Math.floor(smooth / 2);
    const win = new Float64Array(smooth);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < smooth; k++) {
        const j = i - half + k;
        win[k] = j >= 0 && j < n ? Number(scores[j]) : 0;
      }
      const sorted = Array.from(win).sort((a, b) => a - b);
      s[i] = sorted[half];
    }
  } else {
    for (let i = 0; i < n; i++) s[i] = Number(scores[i]);
  }

  const events: EngineEvent[] = [];
  let inEvent = false;
  let startI = 0;
  let below = 0;

  const close = (endI: number) => {
    if (endI - startI + 1 < minWindows) return;
    let peak = -Infinity;
    let peakWin = startI;
    for (let i = startI; i <= endI; i++) {
      if (s[i] > peak) {
        peak = s[i];
        peakWin = i;
      }
    }
    events.push({
      start_win: startI,
      end_win: endI,
      peak: Math.round(peak * 10000) / 10000,
      peak_win: peakWin,
      start_sec: Math.round(startI * HOP_SEC * 1000) / 1000,
      end_sec: Math.round((endI + 1) * HOP_SEC * 1000) / 1000,
      duration_sec: Math.round((endI - startI + 1) * HOP_SEC * 1000) / 1000,
    });
  };

  for (let i = 0; i < n; i++) {
    const v = s[i];
    if (!inEvent) {
      if (v >= th.start) {
        inEvent = true;
        startI = i;
        below = 0;
      }
    } else if (v < th.end) {
      below++;
      if (below >= endHits) {
        close(i - below); // 事件止于最后一个 >= 结束阈值的窗
        inEvent = false;
        below = 0;
      }
    } else {
      below = 0;
    }
  }
  if (inEvent) close(n - 1);
  return events;
}
