"""M2 分析 worker（独立子进程）：四阶段流水线 + 进度回写 + 片段裁剪 + 取消。

由 FastAPI 主进程以 subprocess 拉起：
    python -m app.worker <db_path> <job_id> <input_path> <params_json> <cfg_json> <root_dir>

进度只增不减：stage 只前进；progress 按阶段分段推进。
崩溃续跑：主进程 supervisor 把超时未更新的 analyzing 作业重置为 queued 重新拉起。
"""

from __future__ import annotations

import json
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Optional

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np  # noqa: E402

from app.db import DB  # noqa: E402
from snore_engine import audio, constants, dsp, events, yamnet  # noqa: E402

STAGE_PREFIX = {1: (0, 20), 2: (20, 80), 3: (80, 95), 4: (95, 100)}


def _progress(db: DB, job_id: str, stage: int, frac: float) -> None:
    lo, hi = STAGE_PREFIX[stage]
    db.update_job(job_id, stage=stage, progress=round(min(hi, lo + (hi - lo) * frac), 1))


def _canceled(db: DB, job_id: str) -> bool:
    row = db.get_job(job_id)
    return row is None or row["status"] == "canceled"


def _clip(job_root: Path, orig: str, start: float, end: float, idx: int) -> Optional[str]:
    out = job_root / "clips" / f"{idx:04d}.m4a"
    out.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        "ffmpeg", "-y", "-loglevel", "error",
        "-ss", f"{start:.3f}", "-to", f"{end:.3f}", "-i", orig,
        "-ar", "16000", "-ac", "1", "-c:a", "aac", "-b:a", "96k", str(out),
    ]
    r = subprocess.run(cmd, capture_output=True)
    if r.returncode != 0 or not out.exists():
        return None
    return str(out)


def run_job(db_path: str, job_id: str, input_path: str, params: dict, cfg: dict, root: str) -> None:
    root_path = Path(root)
    job_root = root_path / "data" / "jobs" / job_id
    job_root.mkdir(parents=True, exist_ok=True)
    db = DB(db_path)

    tier = params["sensitivity"]["value"]
    engine = str(cfg.get("detection_engine", "yamnet_dsp"))
    w_yamnet = float(cfg.get("fusion_w_yamnet", constants.W_YAMNET))
    pad = float(params.get("clip_padding_sec", {}).get("value", 1.0))
    merge_gap = float(params.get("clip_merge_gap_sec", {}).get("value", 1.0))
    save_limit = float(params.get("clip_save_limit_min", {}).get("value", 0.0)) * 60.0
    keep_original = bool(params.get("keep_original", {}).get("value", False))

    model_path = str(root_path / "models" / "yamnet.tflite")
    if not Path(model_path).exists():
        db.update_job(job_id, status="failed", stage=1, error="模型文件缺失")
        return

    # ---- 阶段 1：准备音频 ----
    db.update_job(job_id, stage=1, progress=5)
    dec = audio.decode_audio(input_path)
    n = dec.samples.size
    total = 1 + (n - constants.WINDOW_SAMPLES) // constants.HOP_SAMPLES if n >= constants.WINDOW_SAMPLES else 0
    if total == 0:
        db.update_job(job_id, status="failed", stage=1, error="有效音频过短，无法分析")
        return
    db.update_job(job_id, duration_sec=round(dec.duration_sec, 3))
    if dec.decode_errors:
        db.add_integrity_flag(job_id, "decode_errors", f"解码出现 {dec.decode_errors} 处错误")
    if dec.declared_duration_sec and abs(dec.declared_duration_sec - dec.duration_sec) > max(60, dec.duration_sec * 0.01):
        db.add_integrity_flag(job_id, "duration_mismatch", "文件声明时长与实际不符")
    rms_db, peak = audio.window_stats(dec.samples)
    if np.median(rms_db) < -60.0:
        db.add_integrity_flag(job_id, "low_level", "录音电平过低")
    if float(np.mean(peak > 0.999)) > 0.001:
        db.add_integrity_flag(job_id, "clipping", "录音存在削波")
    _progress(db, job_id, 1, 1.0)

    # ---- 阶段 2：识别声音（逐窗打分，带检查点）----
    def on_windows(done: int, total: int) -> None:
        _progress(db, job_id, 2, done / max(total, 1))

    snore = np.zeros(total, dtype=np.float32)
    dsp_s = np.zeros(total, dtype=np.float64)
    if engine in ("yamnet", "yamnet_dsp"):
        scorer = yamnet.load_scorer(model_path)
        snore = scorer.score(dec.samples, progress_cb=on_windows)
        if _canceled(db, job_id):
            return
    if engine in ("yamnet_dsp", "dsp"):
        dsp_s = dsp.dsp_scores(dec.samples, progress_cb=on_windows)
        if _canceled(db, job_id):
            return
    if engine == "yamnet":
        used = snore
    elif engine == "dsp":
        used = dsp_s
    else:
        used = w_yamnet * snore + (1.0 - w_yamnet) * dsp_s

    # 窗口分数持久化（F10 重算复用：只重整理事件，不重新分析音频）
    with open(job_root / "windows.jsonl", "w", encoding="utf-8") as f:
        for i in range(total):
            f.write(
                json.dumps(
                    {
                        "i": i,
                        "t": round(i * constants.HOP_SEC, 4),
                        "snore": round(float(snore[i]), 4),
                        "dsp": round(float(dsp_s[i]), 4),
                        "fused": round(float(used[i]), 4),
                        "rms_db": round(float(rms_db[i]), 2),
                    },
                    ensure_ascii=False,
                )
                + "\n"
            )

    # ---- 阶段 3：整理片段（事件 + 合并 + 留白 + 保存上限 + ffmpeg 裁剪）----
    db.update_job(job_id, stage=3, progress=82)
    evs = events.detect_events(used, tier=tier)

    # 留白 + 合并
    padded = [  # (start, end, [events...])
        [max(0.0, e.start_sec - pad), e.end_sec + pad, [e]] for e in evs
    ]
    merged: list[list[Any]] = []
    for seg in padded:
        if merged and seg[0] - merged[-1][1] <= merge_gap:
            merged[-1][1] = max(merged[-1][1], seg[1])
            merged[-1][2].extend(seg[2])
        else:
            merged.append(seg)

    saved_sec = 0.0
    for idx, (s, e, group) in enumerate(merged):
        ev_ids = []
        for ev in group:
            ev_ids.append(
                db.insert_event(job_id, ev.start_win, ev.start_sec, ev.end_sec, ev.peak)
            )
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
    _progress(db, job_id, 3, 1.0)

    # ---- 阶段 4：生成报告 ----
    db.update_job(job_id, stage=4, progress=97)
    evs_rows = db.list_events(job_id, limit=100000)
    total_event_sec = sum(r["end_sec"] - r["start_sec"] for r in evs_rows)
    duration = dec.duration_sec
    buckets = [0.0] * 48
    counts = [0] * 48
    for r in evs_rows:
        b = int((r["start_sec"] / duration) * 48)
        if 0 <= b < 48:
            buckets[b] += r["end_sec"] - r["start_sec"]
            counts[b] += 1
    report = {
        "job_id": job_id,
        "engine": engine,
        "tier": tier,
        "params": params,
        "duration_sec": round(duration, 3),
        "windows": total,
        "cards": {
            "valid_duration_sec": round(duration, 1),
            "total_event_sec": round(total_event_sec, 1),
            "event_ratio": round(total_event_sec / duration, 4) if duration else 0.0,
            "event_count": len(evs_rows),
            "saved_clip_sec": round(saved_sec, 1),
            "save_limited": save_limit > 0 and saved_sec >= save_limit,
        },
        "distribution_30min": [round(b, 1) for b in buckets],
        "distribution_counts_30min": counts,
        "integrity": [dict(r) for r in db.list_integrity_flags(job_id)],
        "created_at": db.get_job(job_id)["created_at"],
    }
    (job_root / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    (job_root / "events.json").write_text(
        json.dumps(
            [
                {
                    "seq": r["seq"], "start_sec": r["start_sec"], "end_sec": r["end_sec"],
                    "peak": r["peak_score"], "clip_id": r["clip_id"],
                }
                for r in evs_rows
            ],
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    # 原始录音策略（分析完成即删 / 保留）
    if not keep_original:
        Path(input_path).unlink(missing_ok=True)
        db.update_job(job_id, original_kept=0)
    else:
        db.update_job(job_id, original_kept=1)
    db.update_job(job_id, status="done", stage=4, progress=100)


def main() -> None:
    db_path, job_id, input_path, params_json, cfg_json, root = sys.argv[1:7]
    run_job(db_path, job_id, input_path, json.loads(params_json), json.loads(cfg_json), root)


if __name__ == "__main__":
    main()
