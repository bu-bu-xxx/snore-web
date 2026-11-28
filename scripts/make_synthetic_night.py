"""M1.5 合成整夜测试集（仅在服务器执行）。

用 10s 鼾声片段 + 非鼾声片段 + 底噪拼接成 N 小时 16kHz 单声道音频，
并输出事件真值时间表（.gt.jsonl）。鼾声片段首尾各修剪 0.5s 计入真值。

注：事件随机放置，重叠概率低（30 事件/小时 × 10s ≈ 8% 占用），M1 阶段接受。
"""

import argparse
import json
import random
import wave
from pathlib import Path

import numpy as np

SR = 16000


def load_wav(path: Path, sr: int = SR) -> np.ndarray:
    with wave.open(str(path)) as w:
        if w.getframerate() != sr:
            raise ValueError(f"{path} 采样率 {w.getframerate()} != {sr}")
        nch = w.getnchannels()
        data = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
        if nch == 2:
            data = data.reshape(-1, 2).mean(axis=1)
        return data.astype(np.float32) / 32768.0


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(x.astype(np.float64) ** 2)) + 1e-12)


def place(buf: np.ndarray, pos: int, x: np.ndarray) -> int:
    end = min(pos + x.size, buf.size)
    buf[pos:end] += x[: end - pos]
    return end


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--snore-dir", required=True, help="鼾声 10s 片段目录")
    ap.add_argument("--nonsnore-dir", required=True, help="非鼾声 10s 片段目录")
    ap.add_argument("--bg-dir", required=True, help="底噪片段目录")
    ap.add_argument("--hours", type=float, default=1.0)
    ap.add_argument("--snore-rate", type=float, default=30.0, help="鼾声事件数/小时（初始值）")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--out", default="synthetic")
    args = ap.parse_args()

    rng = np.random.default_rng(args.seed)
    snores = sorted(Path(args.snore_dir).glob("*.wav"))
    nons = sorted(Path(args.nonsnore_dir).glob("*.wav"))
    bgs = sorted(Path(args.bg_dir).glob("*.wav"))
    if not (snores and nons and bgs):
        raise SystemExit("某个目录中没有 wav 文件")

    total = int(args.hours * 3600 * SR)
    buf = np.zeros(total, dtype=np.float32)
    gt = []

    # 1) 底噪铺满（-55 ~ -40 dB 增益）
    pos = 0
    while pos < total:
        b = load_wav(rng.choice(bgs))
        g = 10 ** (rng.uniform(-55, -40) / 20) / max(rms(b), 1e-6)
        pos = place(buf, pos, b * g)

    # 2) 非鼾声干扰（每小时 6–15 段）
    n_nons = int(args.hours * rng.integers(6, 15))
    for _ in range(n_nons):
        x = load_wav(rng.choice(nons))
        g = 10 ** (rng.uniform(-35, -20) / 20) / max(rms(x), 1e-6)
        p = int(rng.integers(0, max(1, total - x.size)))
        place(buf, p, x * g)

    # 3) 鼾声事件（-30 ~ -15 dB 增益；首尾修剪 0.5s 计入真值）
    n_sn = int(args.hours * args.snore_rate)
    for _ in range(n_sn):
        x = load_wav(rng.choice(snores))
        g = 10 ** (rng.uniform(-30, -15) / 20) / max(rms(x), 1e-6)
        p = int(rng.integers(0, max(1, total - x.size)))
        place(buf, p, x * g)
        trim = int(0.5 * SR)
        gt.append(
            {
                "start_sec": round((p + trim) / SR, 3),
                "end_sec": round((p + x.size - trim) / SR, 3),
            }
        )
    gt.sort(key=lambda s: s["start_sec"])

    buf = buf / max(np.max(np.abs(buf)), 1e-6) * 0.9
    out_wav = f"{args.out}_{int(args.hours)}h_seed{args.seed}.wav"
    with wave.open(out_wav, "w") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((buf * 32767).astype(np.int16).tobytes())
    with open(out_wav + ".gt.jsonl", "w", encoding="utf-8") as f:
        for s in gt:
            f.write(json.dumps(s) + "\n")

    print(
        json.dumps(
            {
                "out": out_wav,
                "hours": args.hours,
                "snore_events": len(gt),
                "nonsnore_events": n_nons,
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
