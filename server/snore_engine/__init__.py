"""鼾声 Web 版 · 分析引擎（M1 原型）。

流水线：音频 → 16kHz 单声道 PCM → 逐窗打分（YAMNet / DSP / 融合）→ 事件整理 → 报告。
本包只做纯计算，不依赖 Web 框架；M2 阶段再接入 FastAPI 服务层。

约束：所有实验在服务器执行（ssh your-server），本地不运行本包。
"""

__version__ = "0.1.0"
