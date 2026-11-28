# server/ — 后端与分析引擎

M1 阶段：纯分析引擎（CLI），不接 Web。**所有实验在服务器执行**（`ssh your-server`），本地只做代码编辑。

## 服务器布局

```
/root/autodl-tmp/snore-web/
├─ server/           本目录（snore_engine 包）
├─ models/           yamnet.tflite、yamnet_class_map.csv
└─ data/datasets/    khan/、snoring-10s/（实验数据）
```

Python 环境：conda `snore`（python 3.11），依赖见 `requirements.txt`。

## 用法（服务器上执行）

```bash
export PY=/root/miniconda3/envs/snore/bin/python
cd /root/autodl-tmp/snore-web/server

# 单文件分析（默认引擎 yamnet_dsp、标准档）
$PY -m snore_engine analyze /root/autodl-tmp/snore-web/data/datasets/snoring-10s/Snoring/Snoring_00000.wav \
    --engine yamnet_dsp --tier standard --out /root/autodl-tmp/snore-web/out/demo

# 纯模型 / 纯 DSP
$PY -m snore_engine analyze <audio> --engine yamnet
$PY -m snore_engine analyze <audio> --engine dsp
```

输出：`report.json`（统计+事件+参数快照）、`events.json`、`windows.jsonl`（逐窗分数，60k 行/8h）。
