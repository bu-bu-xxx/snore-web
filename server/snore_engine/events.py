"""M1.4 事件整理：平滑 + 阈值 + 迟滞 → 事件段。

口径（《项目启动设计提示词》§4，初始值待标定）：
- 中值平滑 3 窗；
- 迟滞：分数 ≥ 开始阈值进入事件；连续 END_HITS 窗低于结束阈值才收尾；
- 最短事件 1 窗（≈1 秒，功能设计文档 §8："单次事件最短约 1 秒"）。
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
from scipy.signal import medfilt

from .constants import HOP_SEC, WINDOW_SEC

# 灵敏度档位（Snoring 分数，初始值，M1 标定后更新）
TIERS: dict[str, dict[str, float]] = {
    "low": {"start": 0.45, "end": 0.25},
    "standard": {"start": 0.30, "end": 0.15},
    "high": {"start": 0.20, "end": 0.10},
}
SMOOTH_WINDOWS = 3
END_CONSECUTIVE_HITS = 2
MIN_EVENT_WINDOWS = 1


@dataclass
class Event:
    start_win: int
    end_win: int
    peak: float
    peak_win: int

    @property
    def start_sec(self) -> float:
        return round(self.start_win * HOP_SEC, 3)

    @property
    def end_sec(self) -> float:
        return round((self.end_win + 1) * HOP_SEC, 3)

    @property
    def duration_sec(self) -> float:
        return round((self.end_win - self.start_win + 1) * HOP_SEC, 3)

    def to_dict(self) -> dict:
        return {
            "start_win": self.start_win,
            "end_win": self.end_win,
            "start_sec": self.start_sec,
            "end_sec": self.end_sec,
            "duration_sec": self.duration_sec,
            "peak": round(self.peak, 4),
            "peak_sec": round(self.peak_win * HOP_SEC, 3),
        }


def detect_events(
    scores: np.ndarray,
    tier: str = "standard",
    smooth: int = SMOOTH_WINDOWS,
    end_hits: int = END_CONSECUTIVE_HITS,
    min_windows: int = MIN_EVENT_WINDOWS,
) -> list[Event]:
    if tier not in TIERS:
        raise ValueError(f"未知灵敏度档位: {tier}")
    s = np.asarray(scores, dtype=np.float64)
    if smooth and smooth > 1 and s.size >= smooth:
        s = medfilt(s, kernel_size=smooth)

    start_th = TIERS[tier]["start"]
    end_th = TIERS[tier]["end"]
    events: list[Event] = []
    in_event = False
    start_i = 0
    below = 0

    def close(end_i: int) -> None:
        if end_i - start_i + 1 >= min_windows:
            seg = s[start_i : end_i + 1]
            events.append(
                Event(
                    start_win=start_i,
                    end_win=end_i,
                    peak=float(seg.max()),
                    peak_win=start_i + int(seg.argmax()),
                )
            )

    for i, v in enumerate(s):
        if not in_event:
            if v >= start_th:
                in_event = True
                start_i = i
                below = 0
        else:
            if v < end_th:
                below += 1
                if below >= end_hits:
                    close(i - below)  # 事件止于最后一个 ≥ 结束阈值的窗
                    in_event = False
                    below = 0
            else:
                below = 0

    if in_event:
        close(s.size - 1)
    return events
