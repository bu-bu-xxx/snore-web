"""命令行入口：python -m snore_engine analyze <audio> [选项]（仅在服务器上执行）。"""

from __future__ import annotations

import argparse
import json

from . import pipeline


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        prog="snore_engine", description="鼾声分析引擎 CLI（M1 原型，实验仅在服务器执行）"
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    a = sub.add_parser("analyze", help="分析一个音频文件并输出报告")
    a.add_argument("input", help="输入音频（m4a/wav/mp3/aac/ogg）")
    a.add_argument(
        "--engine",
        choices=pipeline.ENGINES,
        default="yamnet_dsp",
        help="检测引擎：yamnet（纯模型）/ yamnet_dsp（融合，默认）/ dsp（纯启发式）",
    )
    a.add_argument(
        "--tier", choices=["low", "standard", "high"], default="standard", help="灵敏度档位"
    )
    a.add_argument("--model", default=None, help="YAMNet tflite 路径（默认 仓库根/models/yamnet.tflite）")
    a.add_argument("--class-map", default=None, help="yamnet_class_map.csv 路径（校验 Snoring 索引）")
    a.add_argument("--w-yamnet", type=float, default=None, help="融合权重（默认 0.6，仅 yamnet_dsp）")
    a.add_argument("--out", default=None, help="输出目录（默认 <input>.out）")
    a.add_argument("--no-windows", action="store_true", help="不写 windows.jsonl（提速/省空间）")

    args = parser.parse_args(argv)
    if args.cmd == "analyze":
        out_dir = args.out or (args.input + ".out")
        report = pipeline.run(
            args.input,
            engine=args.engine,
            tier=args.tier,
            model_path=args.model,
            class_map_csv=args.class_map,
            out_dir=out_dir,
            write_windows=not args.no_windows,
            w_yamnet=args.w_yamnet,
        )
        print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
