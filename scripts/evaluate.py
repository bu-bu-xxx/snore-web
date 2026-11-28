"""M1.6 双引擎评估（仅在服务器执行）。

事件与真值按 IoU ≥ 阈值匹配（一对一贪心），输出：
- tp/fp/missed 计数、检出率（detected_ratio）、每小时误报数（fp_per_hour）；
- 各引擎耗时（吞吐对比）。
注意：本项目的"检出率"等指标只用于内部标定，不进入任何用户界面。
"""

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "server"))

from snore_engine import pipeline  # noqa: E402


def iou(a: dict, b: dict) -> float:
    s = max(a["start_sec"], b["start_sec"])
    e = min(a["end_sec"], b["end_sec"])
    inter = max(0.0, e - s)
    union = (a["end_sec"] - a["start_sec"]) + (b["end_sec"] - b["start_sec"]) - inter
    return inter / union if union > 0 else 0.0


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--wav", required=True)
    ap.add_argument("--gt", required=True)
    ap.add_argument("--engines", nargs="+", default=["yamnet", "yamnet_dsp", "dsp"])
    ap.add_argument("--tier", default="standard")
    ap.add_argument("--model", default=None)
    ap.add_argument("--iou-th", type=float, default=0.5)
    args = ap.parse_args()

    gt = [json.loads(l) for l in open(args.gt, encoding="utf-8")]
    results = {}
    hours = None
    for eng in args.engines:
        r = pipeline.run(
            args.wav,
            engine=eng,
            tier=args.tier,
            model_path=args.model,
            out_dir=f"eval_out/{eng}",
            write_windows=False,
        )
        hours = r["duration_sec"] / 3600
        used: set[int] = set()
        tp = fp = 0
        for ev in r["events"]:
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
        results[eng] = {
            "tp": tp,
            "fp": fp,
            "missed": missed,
            "detected_ratio": round(tp / len(gt), 3) if gt else None,
            "fp_per_hour": round(fp / hours, 1) if hours else None,
            "events": r["event_count"],
            "elapsed_sec": r["elapsed_sec"],
        }

    print(
        json.dumps(
            {
                "hours": round(hours, 2) if hours else None,
                "gt_events": len(gt),
                "tier": args.tier,
                "iou_th": args.iou_th,
                "engines": results,
            },
            ensure_ascii=False,
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
