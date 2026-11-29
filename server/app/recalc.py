"""F10 调整参数并重算（独立子进程）：只重整理事件与片段，不重新分析音频。

用法：python -m app.recalc <db_path> <job_id> <tier> <root>
依据：worker 阶段 2 落盘的 windows.jsonl（窗口分数缓存）；复核按 IoU ≥ 0.5 继承。

两种片段策略：
- 原始录音还在：按新事件重新切片段（旧片段目录会被替换）。
- 原始录音已删除（默认 keep_original=false 时分析完即删）：**保留已有片段行和文件**，
  新事件按时间重叠映射到旧片段；映射不到的只统计、不回听。避免"重算一次就把
  可回听片段永久弄丢"。
"""

from __future__ import annotations

import json
import shutil
import sys
import time
from pathlib import Path
from typing import Any, Optional

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.db import DB  # noqa: E402
from app.distribution import fill_distribution  # noqa: E402
from app.worker import _clip  # noqa: E402
from snore_engine import events  # noqa: E402

# 历史报告的窗口缓存列：新产品固定 engine=yamnet（用 "snore" 列）；
# yamnet_dsp / dsp 仅用于重算旧报告时读取当时落盘的缓存。
SERIES_KEY = {"yamnet_dsp": "fused", "yamnet": "snore", "dsp": "dsp"}


def _iou(a0: float, a1: float, b0: float, b1: float) -> float:
    inter = max(0.0, min(a1, b1) - max(a0, b0))
    union = (a1 - a0) + (b1 - b0) - inter
    return inter / union if union > 0 else 0.0


def _overlap(a0: float, a1: float, b0: float, b1: float) -> float:
    return max(0.0, min(a1, b1) - max(a0, b0))


def recalc_job(db_path: str, job_id: str, tier: str, root: str) -> dict:
    t0 = time.time()
    root_path = Path(root)
    job_root = root_path / "data" / "jobs" / job_id
    db = DB(db_path)
    job = db.get_job(job_id)
    if job is None or job["status"] != "done":
        return {"ok": False, "reason": "作业未完成，无法重算"}
    if tier not in events.TIERS:
        return {"ok": False, "reason": f"未知档位: {tier}"}

    params = json.loads(job["params_json"])
    engine = job["engine"]
    key = SERIES_KEY.get(engine, "fused")
    pad = float(params.get("clip_padding_sec", {}).get("value", 1.0))
    merge_gap = float(params.get("clip_merge_gap_sec", {}).get("value", 1.0))
    save_limit = float(params.get("clip_save_limit_min", {}).get("value", 0.0)) * 60.0

    # 读窗口分数缓存
    series = []
    with open(job_root / "windows.jsonl", encoding="utf-8") as f:
        for line in f:
            series.append(float(json.loads(line)[key]))
    used = np.asarray(series, dtype=np.float64)
    evs = events.detect_events(used, tier=tier)

    old = db.list_events(job_id, limit=1000000)
    old_total = sum(o["end_sec"] - o["start_sec"] for o in old)
    old_count = len(old)

    # 复核继承（与旧事件 IoU ≥ 0.5）
    carries: list[Optional[str]] = []
    for ev in evs:
        best, best_j = -1.0, None
        for j, o in enumerate(old):
            v = _iou(ev.start_sec, ev.end_sec, o["start_sec"], o["end_sec"])
            if v > best:
                best, best_j = v, j
        carries.append(old[best_j]["review"] if best_j is not None and best >= 0.5 else None)

    input_path = job["original_path"] or ""
    original_exists = bool(input_path) and Path(input_path).exists()

    # 替换事件与片段：
    # - 原始录音还在：事件+片段都重建，重新切片；
    # - 原始录音已删：只重建事件，保留旧片段行/文件，新事件按重叠映射。
    kept_clips: list[Any] = []
    if original_exists:
        db.replace_events_and_clips(job_id)
        shutil.rmtree(job_root / "clips", ignore_errors=True)
        (job_root / "clips").mkdir(parents=True, exist_ok=True)
        saved_sec = 0.0
    else:
        kept_clips = [c for c in db.list_clips(job_id) if c["path"] and Path(c["path"]).exists()]
        db.replace_events_keep_clips(job_id)
        saved_sec = sum(float(c["duration_sec"]) for c in kept_clips)

    def _match_clip(start: float, end: float) -> Optional[dict[str, Any]]:
        """为事件找时间重叠最多、且片段文件存在的旧片段。"""
        best, best_overlap = None, 0.0
        for c in kept_clips:
            ov = _overlap(start, end, float(c["start_sec"]), float(c["end_sec"]))
            if ov > best_overlap:
                best, best_overlap = c, ov
        return best

    padded = [[max(0.0, e.start_sec - pad), e.end_sec + pad, [e], [c]] for e, c in zip(evs, carries)]
    merged: list[list] = []
    for seg in padded:
        if merged and seg[0] - merged[-1][1] <= merge_gap:
            merged[-1][1] = max(merged[-1][1], seg[1])
            merged[-1][2].extend(seg[2])
            merged[-1][3].extend(seg[3])
        else:
            merged.append(seg)

    for idx, (s, e, group, reviews) in enumerate(merged):
        ev_ids = []
        for ev, rv in zip(group, reviews):
            ev_id = db.insert_event(job_id, ev.start_win, ev.start_sec, ev.end_sec, ev.peak)
            if rv:
                db.set_review(job_id, ev_id, rv)
            ev_ids.append(ev_id)

        if original_exists:
            if save_limit > 0 and saved_sec >= save_limit:
                continue  # 超上限：仅统计，不保存片段
            clip_path = _clip(job_root, input_path, s, e, idx)
            dur = e - s
            clip_id = db.insert_clip(job_id, clip_path or "", s, e, dur, ev_ids, missing=0 if clip_path else 1)
            if clip_id:
                for ev_id in ev_ids:
                    db.set_event_clip(job_id, ev_id, clip_id)
            if clip_path:
                saved_sec += dur
                if save_limit > 0 and saved_sec >= save_limit:
                    db.add_integrity_flag(job_id, "save_limit_reached", "录音已按上限停止保存")
        else:
            # 原始录音已删除：事件映射到已有片段（按事件本身区间，不算留白）
            for ev_id, ev in zip(ev_ids, group):
                clip = _match_clip(ev.start_sec, ev.end_sec)
                if clip is not None:
                    db.set_event_clip(job_id, ev_id, clip["id"])

    # 更新报告与快照（"未校准"标识由前端固定展示，不随重算改变）
    rows = db.list_events(job_id, limit=1000000)
    total_event_sec = sum(r["end_sec"] - r["start_sec"] for r in rows)
    duration = job["duration_sec"] or 0.0
    buckets, counts, bucket_sec = fill_distribution(rows, duration)
    params["sensitivity"] = {"value": tier, "flag": "user", "locked": False}
    report = json.loads((job_root / "report.json").read_text(encoding="utf-8"))
    report["tier"] = tier
    report["params"] = params
    report["cards"] = {
        "valid_duration_sec": round(duration, 1),
        "total_event_sec": round(total_event_sec, 1),
        "event_ratio": round(total_event_sec / duration, 4) if duration else 0.0,
        "event_count": len(rows),
        "saved_clip_sec": round(saved_sec, 1),
        "save_limited": save_limit > 0 and saved_sec >= save_limit,
    }
    report["distribution_30min"] = [round(b, 1) for b in buckets]
    report["distribution_counts_30min"] = counts
    report["distribution_bucket_sec"] = round(bucket_sec, 3)
    report["original_available"] = bool(original_exists)
    report["recalc"] = {
        "note": (
            "已按新参数重新整理事件（未重新分析音频）"
            if original_exists
            else "已按新参数重新整理事件（未重新分析音频）；原始录音已删除，保留原有回听片段，新增事件可能没有回听片段"
        ),
        "prev": {"tier": job["tier"], "event_count": old_count, "total_event_sec": round(old_total, 1)},
        "now": {"tier": tier, "event_count": len(rows), "total_event_sec": round(total_event_sec, 1)},
    }
    (job_root / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    db.update_job(job_id, tier=tier, params_json=json.dumps(params, ensure_ascii=False))
    return {
        "ok": True,
        "events": len(rows),
        "kept_clips": len(kept_clips),
        "elapsed_sec": round(time.time() - t0, 1),
    }


def main() -> None:
    db_path, job_id, tier, root = sys.argv[1:5]
    print(json.dumps(recalc_job(db_path, job_id, tier, root), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
