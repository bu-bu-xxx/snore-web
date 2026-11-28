"""M1.7 阈值与融合权重扫描（仅在服务器执行）。

打分只做一次（yamnet 一次、dsp 一次），随后在缓存分数序列上扫：
- 灵敏度三档 × {yamnet, dsp}；
- 灵敏度三档 × 融合权重 {0.4, 0.6, 0.8}。
输出各组合的检出率与每小时误报，供阈值标定与 A/B 决策。
"""

import argparse
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "server"))

from snore_engine import audio, dsp, events, pipeline, yamnet  # noqa: E402
from evaluate import iou  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--wav", required=True)
    ap.add_argument("--gt", required=True)
    ap.add_argument("--model", default=None)
    ap.add_argument("--tiers", nargs="+", default=["low", "standard", "high"])
    ap.add_argument("--weights", nargs="+", type=float, default=[0.4, 0.6, 0.8])
    ap.add_argument("--iou-th", type=float, default=0.5)
    args = ap.parse_args()

    gt = [json.loads(l) for l in open(args.gt, encoding="utf-8")]
    t0 = time.time()
    dec = audio.decode_audio(args.wav)
    hours = dec.duration_sec / 3600

    scorer = yamnet.load_scorer(args.model or pipeline._default_model_path())
    snore = scorer.score(dec.samples)
    t_yam = time.time()
    dsp_s = dsp.dsp_scores(dec.samples)
    t_dsp = time.time()

    series = []
    for tier in args.tiers:
        series.append((f"yamnet/{tier}", snore, tier))
        series.append((f"dsp/{tier}", dsp_s, tier))
    for w in args.weights:
        fused = w * snore + (1.0 - w) * dsp_s
        for tier in args.tiers:
            series.append((f"yamnet_dsp_w{w}/{tier}", fused, tier))

    out = {}
    for name, s, tier in series:
        evs = events.detect_events(s, tier=tier)
        used: set[int] = set()
        tp = fp = 0
        for ev in evs:
            ev = ev.to_dict()
            best, best_j = -1.0, None
            for j, g in enumerate(gt):
                if j in used:
                    continue
                v = iou(ev, g)
                if v > best:
                    best, best_j = v, j
            if best_j is not None and best >= args.iou_th:
                tp += 1
                used.add(best_j)
            else:
                fp += 1
        missed = len(gt) - len(used)
        out[name] = {
            "tp": tp,
            "fp": fp,
            "missed": missed,
            "detected_ratio": round(tp / len(gt), 3) if gt else None,
            "fp_per_hour": round(fp / hours, 1) if hours else None,
        }

    print(
        json.dumps(
            {
                "hours": round(hours, 2),
                "gt_events": len(gt),
                "iou_th": args.iou_th,
                "score_time_sec": {
                    "yamnet": round(t_yam - t0, 1),
                    "dsp": round(t_dsp - t_yam, 1),
                },
                "results": out,
            },
            ensure_ascii=False,
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
