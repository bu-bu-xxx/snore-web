"""全局数值口径（初始值，对应《项目启动设计提示词》§4，待标定）。

窗口口径与 YAMNet 模型固定帧长一致：
- 0.975s 窗 / 0.4875s 跳（50% 重叠）→ 事件边界 ±0.5s 精度来源；
- 单次事件最短约 1 个窗（≈1 秒），与功能设计文档 §8 一致。
"""

SAMPLE_RATE = 16000          # 解码重采样目标：16 kHz 单声道
WINDOW_SAMPLES = 15600       # YAMNet TFLite 固定输入帧长（0.975s @16k）
HOP_SAMPLES = 7800           # 帧步进（0.4875s）
WINDOW_SEC = WINDOW_SAMPLES / SAMPLE_RATE
HOP_SEC = HOP_SAMPLES / SAMPLE_RATE

# YAMNet 521 类中 "Snoring" 的类别索引（以 yamnet_class_map.csv 为准：/m/01d3sd → 38）
SNORING_CLASS_INDEX = 38

# 融合权重（A+B）：score = W_YAMNET * snore + (1 - W_YAMNET) * dsp
# M1 两个合成夜种子实测：0.4 最优且稳定（检出率 66.7%/80.0%，误报 16/20 每小时）
W_YAMNET = 0.4
