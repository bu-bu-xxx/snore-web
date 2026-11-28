"""M1.7 吞吐基准（仅在服务器执行）：整夜音频分析耗时 + 峰值内存（RSS）。"""

import argparse
import json
import resource
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "server"))

from snore_engine import pipeline  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--wav", required=True)
    ap.add_argument("--engine", default="yamnet_dsp")
    ap.add_argument("--tier", default="standard")
    ap.add_argument("--w-yamnet", type=float, default=None)
    args = ap.parse_args()

    t0 = time.time()
    r = pipeline.run(
        args.wav,
        engine=args.engine,
        tier=args.tier,
        w_yamnet=args.w_yamnet,
        out_dir=None,
        write_windows=False,
    )
    wall = time.time() - t0
    peak_mb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024  # Linux: KB
    print(
        json.dumps(
            {
                "engine": args.engine,
                "tier": args.tier,
                "w_yamnet": args.w_yamnet,
                "duration_sec": r["duration_sec"],
                "windows": r["windows"],
                "events": r["event_count"],
                "elapsed_sec": round(wall, 1),
                "peak_rss_mb": round(peak_mb, 1),
            },
            ensure_ascii=False,
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
