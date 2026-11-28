#!/usr/bin/env bash
# M1 合成整夜 + 三引擎评估（在服务器 /root/autodl-tmp/snore-web 下执行）
set -euo pipefail
PY=/root/miniconda3/envs/snore/bin/python
ROOT=/root/autodl-tmp/snore-web
HOURS=${HOURS:-1}
SEED=${SEED:-42}
TIER=${TIER:-standard}

cd "$ROOT/scripts"

echo "=== 合成 ${HOURS}h 整夜测试集 ==="
$PY make_synthetic_night.py \
  --snore-dir "$ROOT/data/datasets/snoring-10s/Snoring" \
  --nonsnore-dir "$ROOT/data/datasets/snoring-10s/Non Snoring" \
  --bg-dir "$ROOT/data/datasets/khan/background_noise" \
  --hours "$HOURS" --seed "$SEED" --out "$ROOT/data/synthetic"

echo "=== 三引擎评估（tier=${TIER}） ==="
$PY evaluate.py \
  --wav "$ROOT/data/synthetic/synthetic_${HOURS}h_seed${SEED}.wav" \
  --gt "$ROOT/data/synthetic/synthetic_${HOURS}h_seed${SEED}.wav.gt.jsonl" \
  --engines yamnet yamnet_dsp dsp --tier "$TIER"

echo "=== eval done ==="
