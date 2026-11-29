"""分布图分桶（不含重依赖，可被 worker / recalc / main 复用）。

规则：整夜录音目标 30 分钟一桶；短录音按总时长等比缩小。
每个桶宽度 = 总时长 / 桶数，桶数取 [4, 48]，写进报告的 distribution_bucket_sec，
前端刻度与点击筛选都用同一个桶宽，避免"图上的桶"和"筛选的时间段"对不上。
"""

from __future__ import annotations

import math
from typing import Any

DIST_TARGET_BUCKET_SEC = 1800.0
DIST_MIN_BUCKETS = 4
DIST_MAX_BUCKETS = 48


def distribution_plan(duration_sec: float) -> tuple[int, float]:
    """返回 (桶数, 每桶秒数)。"""
    duration = max(float(duration_sec), 1.0)
    count = int(math.ceil(duration / DIST_TARGET_BUCKET_SEC))
    count = max(DIST_MIN_BUCKETS, min(DIST_MAX_BUCKETS, count))
    return count, duration / count


def fill_distribution(rows: list[Any], duration_sec: float) -> tuple[list[float], list[int], float]:
    """把事件按"录音内绝对时间 / 每桶秒数"填进固定宽度的桶。"""
    count, span = distribution_plan(duration_sec)
    buckets = [0.0] * count
    counts = [0] * count
    for r in rows:
        start = float(r["start_sec"])
        end = float(r["end_sec"])
        b = int(start / span)
        b = max(0, min(count - 1, b))
        buckets[b] += end - start
        counts[b] += 1
    return buckets, counts, span
