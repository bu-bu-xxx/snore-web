#!/usr/bin/env bash
# M1 冒烟测试：三引擎各分析一个鼾声样本（在服务器 /root/autodl-tmp/snore-web 下执行）
set -euo pipefail
PY=/root/miniconda3/envs/snore/bin/python
ROOT=/root/autodl-tmp/snore-web
WAV="$ROOT/data/datasets/snoring-10s/Snoring/Snoring_00000.wav"

cd "$ROOT/server"

echo "=== 1) yamnet_dsp（默认融合引擎，写 windows.jsonl） ==="
$PY -m snore_engine analyze "$WAV" --engine yamnet_dsp --tier standard --out "$ROOT/out/smoke_dsp"

echo "=== 2) yamnet（纯模型） ==="
$PY -m snore_engine analyze "$WAV" --engine yamnet --tier standard --out "$ROOT/out/smoke_yamnet" --no-windows

echo "=== 3) dsp（纯启发式） ==="
$PY -m snore_engine analyze "$WAV" --engine dsp --tier standard --out "$ROOT/out/smoke_dsp_only" --no-windows

echo "=== smoke done ==="
ls "$ROOT/out"
