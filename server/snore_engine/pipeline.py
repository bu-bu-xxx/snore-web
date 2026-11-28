"""M1 流水线编排：解码 → 逐窗打分（YAMNet / DSP / 融合）→ 事件整理 → 报告输出。"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Optional

import numpy as np

from . import audio, dsp, events, yamnet
from .constants import HOP_SAMPLES, HOP_SEC, SAMPLE_RATE, WINDOW_SAMPLES, WINDOW_SEC, W_YAMNET

ENGINES = ("yamnet", "yamnet_dsp", "dsp")


def _default_model_path() -> str:
    # 仓库根/models/yamnet.tflite（server/snore_engine/pipeline.py → 上两级）
    return str(Path(__file__).resolve().parents[2] / "models" / "yamnet.tflite")


def run(
    input_path: str,
    engine: str = "yamnet_dsp",
    tier: str = "standard",
    model_path: Optional[str] = None,
    class_map_csv: Optional[str] = None,
    out_dir: Optional[str] = None,
    write_windows: bool = True,
    w_yamnet: Optional[float] = None,
) -> dict:
    """分析单个音频文件，返回报告 dict；out_dir 非空时写 windows.jsonl/events.json/report.json。"""
    if engine not in ENGINES:
        raise ValueError(f"未知引擎: {engine}")
    if w_yamnet is not None and not (0.0 <= w_yamnet <= 1.0):
        raise ValueError(f"融合权重需在 0–1 之间: {w_yamnet}")
    t0 = time.time()

    dec = audio.decode_audio(input_path)
    n = dec.samples.size
    n_win = 1 + (n - WINDOW_SAMPLES) // HOP_SAMPLES if n >= WINDOW_SAMPLES else 0
    times = np.arange(n_win) * HOP_SEC
    rms_db, _ = audio.window_stats(dec.samples)

    snore = np.zeros(n_win, dtype=np.float32)
    dsp_s = np.zeros(n_win, dtype=np.float64)
    if engine in ("yamnet", "yamnet_dsp"):
        scorer = yamnet.load_scorer(model_path or _default_model_path(), class_map_csv)
        snore = scorer.score(dec.samples)
    if engine in ("yamnet_dsp", "dsp"):
        dsp_s = dsp.dsp_scores(dec.samples)

    if engine == "yamnet":
        used = snore
    elif engine == "dsp":
        used = dsp_s
    else:
        w = W_YAMNET if w_yamnet is None else w_yamnet
        used = w * snore + (1.0 - w) * dsp_s

    evs = events.detect_events(used, tier=tier)
    total_event_sec = sum(e.duration_sec for e in evs)

    report = {
        "engine": engine,
        "tier": tier,
        "params": {
            **events.TIERS[tier],
            "smooth_windows": events.SMOOTH_WINDOWS,
            "end_hits": events.END_CONSECUTIVE_HITS,
            "min_event_windows": events.MIN_EVENT_WINDOWS,
            "fusion_w_yamnet": W_YAMNET if w_yamnet is None else w_yamnet,
        },
        "input": str(input_path),
        "sample_rate": SAMPLE_RATE,
        "window_sec": WINDOW_SEC,
        "hop_sec": HOP_SEC,
        "windows": int(n_win),
        "duration_sec": round(dec.duration_sec, 3),
        "declared_duration_sec": round(dec.declared_duration_sec, 3)
        if dec.declared_duration_sec is not None
        else None,
        "decode_errors": dec.decode_errors,
        "events": [e.to_dict() for e in evs],
        "event_count": len(evs),
        "event_total_sec": round(total_event_sec, 3),
        "elapsed_sec": round(time.time() - t0, 2),
    }

    if out_dir:
        out = Path(out_dir)
        out.mkdir(parents=True, exist_ok=True)
        if write_windows and n_win:
            with open(out / "windows.jsonl", "w", encoding="utf-8") as f:
                for i in range(n_win):
                    f.write(
                        json.dumps(
                            {
                                "i": i,
                                "t": round(float(times[i]), 4),
                                "snore": round(float(snore[i]), 4),
                                "dsp": round(float(dsp_s[i]), 4),
                                "fused": round(float(used[i]), 4),
                                "rms_db": round(float(rms_db[i]), 2),
                            },
                            ensure_ascii=False,
                        )
                        + "\n"
                    )
        with open(out / "events.json", "w", encoding="utf-8") as f:
            json.dump(report["events"], f, ensure_ascii=False, indent=2)
        with open(out / "report.json", "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
        report["out_dir"] = str(out)

    return report
