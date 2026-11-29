# 鼾声 Web 版｜项目启动设计提示词（工程侧）

- 版本：v1.0（初稿）
- 日期：2026-11-28
- 定位：工程侧规格与技术口径。功能、交互、文案以《鼾声Web版-功能设计文档.md》（v1.1）为准；两者冲突时，**数值口径以本文为准**。
- 状态：初稿。所有标注「初始值」的数字将在 M1 用公开数据集标定、拿到真实整夜录音后精调；A / A+B 两套检测引擎都实现，最终由使用者本人实测决定选哪套。

---

## 1. 已确认的技术选型

| 项 | 选型 | 备注 |
| --- | --- | --- |
| 后端 | Python 3.12 + FastAPI + Uvicorn | 与 ML 同生态 |
| 分析引擎 | Python：YAMNet + 可选 DSP 融合 | 双引擎都实现，L1 配置切换（A/B 实测） |
| 前端 | Vue3 + Vite + TypeScript + Pinia + Vue Router + tus-js-client + ECharts | 移动优先；时间轴用 ECharts 自定义系列 |
| 存储 | SQLite（WAL）+ 文件系统 | 音频片段不入 BLOB |
| 作业 | 进程内子进程（multiprocessing spawn，零外部依赖） | 无 Redis；崩溃由 API 重拉、按检查点续跑 |
| 解码 | PyAV 流式 + ffmpeg CLI 兜底 | 坏帧容错 → 完整性标记 |
| 部署 | Linux / VPS，Docker 单容器 | 镜像内置 ffmpeg；卷挂载 data/、models/、config/ |

## 2. 仓库与目录

```
snore-web/
├─ docs/                功能设计文档、工程侧提示词（本文）、开发计划
├─ web/                 Vue3 前端（5 页面）
├─ server/              FastAPI 后端 + 分析引擎
├─ config/              deployer.conf（真实配置，不入库）；deployer.example.conf（样例入库）
├─ data/                运行时数据（不入库）
│  ├─ uploads/{job_id}/        上传暂存的原始录音（分析完成后按策略删）
│  └─ jobs/{job_id}/           作业产物：
│     ├─ original.ext          原始录音（若选择保留）
│     ├─ windows.jsonl         每 0.48s 一窗：{t, snore, dsp, rms_db}
│     ├─ checkpoint.json       阶段检查点（崩溃续跑）
│     ├─ events.json           事件段（与 SQLite 同步）
│     ├─ clips/NNN.m4a         回听片段（含留白，支持 Range）
│     └─ report.json           报告快照（导出用）
├─ models/              模型文件（不入库）：yamnet.tflite
├─ scripts/             评估 / 维护 / 部署脚本
└─ tests/
```

## 3. 分析流水线（对应进度页四阶段）

| 阶段 | 名称 | 内容 |
| --- | --- | --- |
| 1 | 准备音频 | 校验格式/大小/时长 → PyAV 解码为 16kHz 单声道 PCM 缓存 → 完整性探测（坏帧、电平、削波、带宽、静音、尾短、时长不符） |
| 2 | 识别声音 | 0.96s 窗 / 0.48s 跳 → 每窗输出 {t, snore_score, dsp_score, rms_db} 写入 windows.jsonl；按检查点间隔落盘 |
| 3 | 整理片段 | 平滑（中值窗）→ 阈值 + 迟滞 → 事件段 → 留白/合并间隔 → ffmpeg 裁剪 m4a 片段 → 保存上限裁剪 → 事件落库 |
| 4 | 生成报告 | 五卡统计、时间轴、分布、完整性标记、参数快照（含默认/修改/被钳制标记）→ report.json + 落库 |

- **F10 重算**：只重跑阶段 3/4，复用缓存窗口分数（不重新推断），保证"数秒内完成、未重新分析音频"。
- **崩溃续跑**：进度 = 已落盘窗口数的单调值；分析子进程死亡由 API 进程重拉，从 checkpoint.json 继续。
- **两套引擎**：`detection_engine = yamnet | yamnet_dsp | dsp`（L1 配置，使用者无感），A/B 实测后由部署者固定。

## 4. 数值口径（初始值，待标定）

| 项 | 初始值 | 说明 |
| --- | --- | --- |
| 音频规格 | 16 kHz 单声道 | 解码重采样目标 |
| 支持格式 | m4a / wav / mp3 / aac / ogg | 设计文档 F2 |
| 时长范围 | 10 分钟 – 14 小时 | 设计文档 F1 |
| 单文件上限 | 2 GB | 可配 |
| 分析窗口 | 0.96 s 窗 / 0.48 s 跳（50% 重叠） | 与"±0.5 秒误差""最短约 1 秒"口径一致 |

灵敏度档位（Snoring 分数阈值，初始值）：

| 档位 | 开始阈值 | 结束阈值 | 最短事件 | 平滑窗数 | 结束连续命中 |
| --- | --- | --- | --- | --- | --- |
| 低 | 0.45 | 0.25 | 1.0 s | 3（中值） | 2 |
| 标准 | 0.30 | 0.15 | 1.0 s | 3（中值） | 2 |
| 高 | 0.20 | 0.10 | 1.0 s | 3（中值） | 2 |

- DSP 启发式：30–300 Hz 带通能量 + 包络调制周期性（0.2–1 Hz，鼾声典型节奏）→ 归一化 0–1 分数，与模型窗口对齐。
- 融合（A+B）：`score = W × snore(YAMNet) + (1−W) × dsp`；**M1 双种子实测标定 W = 0.4**（检出率 66.7%/80.0%、误报 16/20 每小时，显著优于 W=0.6）。
- 峰值分数 = 段内最高窗口分数。
- 实测吞吐（服务器 32 核 CPU）：8h 音频 ≈ **10.7 分钟**（5.9 万窗）；当前峰值内存 ≈ 14 GB（DSP 实现待优化，见风险 §10）。

完整性提示触发阈值（初始值）：

| 提示 | 条件 |
| --- | --- |
| 录音电平过低 | 全夜窗口 RMS 中位数 < −60 dBFS |
| 存在长段静音 | 连续 ≥60 s 窗口 RMS < −50 dBFS |
| 录音存在削波 | 达 0 dBFS 的采样点占比 > 0.1% |
| 源音频带宽不足 | 源采样率 <8 kHz 或码率 <32 kbps |
| 声明时长与实际不符 | 元数据与实解时长差 >1% 且 >60 s |
| 解码出现 N 处错误 | 解码器报错计数 >0 |
| 末尾不足 X 秒未参与分析 | 尾部余量 <1 s |

其他运行口径：

| 项 | 初始值 |
| --- | --- |
| 密度提示 | ≥60 段/小时 |
| 时间轴聚合 | 事件 >1000 段 → 密度带 |
| 检查点间隔 | 每 600 窗（≈4.8 分钟） |
| 分析超时 | 240 分钟（可配） |
| 并发 | 同时最多 1 个分析作业，其余排队（可配） |
| 保留期 | 7 / 30 / 90 / 0（永久），默认 30 天 |
| 原始录音 | 默认分析完成即删（可配） |

## 5. L1 配置格式

- 纯文本 `key = value`，`#` 注释；样例见 `config/deployer.example.conf`。
- 锁定语法：`locked.<key> = 原因`，锁定后前端对应控件置灰并显示"由部署者固定"。
- 生效规则：启动时加载一次；运行中修改需重启生效（v1 不做热重载）。
- 运行项样例：`storage_dir / disk_watermark / max_parallel_jobs / analysis_timeout_min / checkpoint_windows / model_path / model_sha256 / log_level / timezone`。

## 6. HTTP API 概览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/files/` | tus 上传端点（tus-js-client，断点续传） |
| POST | `/api/jobs` | 创建分析作业 `{upload_id, params}` |
| GET | `/api/jobs/{id}` | 状态/进度（轮询兜底） |
| GET | `/api/jobs/{id}/progress` | SSE 进度流 |
| POST | `/api/jobs/{id}/cancel` / `/retry` | 取消 / 失败重试 |
| GET | `/api/jobs/{id}/report` | 报告数据 |
| GET | `/api/jobs/{id}/events` | 事件列表（分页，>500 段虚拟滚动） |
| GET | `/api/jobs/{id}/clips/{n}.m4a` | 片段回听（支持 Range） |
| PUT | `/api/jobs/{id}/events/{n}/review` | 复核标记（是/不是/不确定） |
| POST | `/api/jobs/{id}/recalc` | F10 重算（仅阈值类参数） |
| GET | `/api/jobs/{id}/export.json` / `.csv` | F13 导出 |
| GET | `/api/history` | 历史列表（含磁盘占用与保留期） |
| DELETE | `/api/jobs/{id}` | 删除记录与全部文件 |
| GET | `/api/config` | 只读生效配置（F14） |
| POST | `/api/auth` | F15 口令（第二版） |

## 7. 数据模型（SQLite）

| 表 | 关键字段 |
| --- | --- |
| jobs | id, upload_id, created_at, status(queued/analyzing/done/failed/canceled/deleted), stage(1–4), progress, duration_sec, filename, size_bytes, params_json（含 default/user/clamped 标记）, config_snapshot_json, error, original_path, original_kept, retention_days, recalc_base_job_id |
| events | id, job_id, seq, start_sec, end_sec, peak_score, review(是/不是/不确定/NULL), reviewed_at, clip_id |
| clips | id, job_id, path, start_sec, end_sec, duration_sec, event_ids, missing |
| integrity_flags | id, job_id, code, detail |
| uploads | upload_id, size, offset, filename, metadata, expires_at |
| schema_version | version |

音频文件一律存文件系统，DB 只存路径与元数据。

## 8. 前端结构

```
web/src/
├─ pages/      Home / JobProgress / Report / History / About
├─ components/ Uploader, ResumableUpload, ParamsPanel, ProgressStages,
│              OverviewCards, IntegrityNotes, Timeline, Distribution,
│              EventList, PlayerBar, ReviewBar, ParamSnapshot
├─ stores/     upload / job / report / config
├─ api/        client（tus + fetch + SSE）
└─ router/
```

- 时间轴：ECharts 自定义系列（色块、全夜/2h/1h 缩放、悬停、密度带聚合）。
- 分布图：ECharts 柱状（按录音总时长灵活分桶：目标约 30 分钟一桶、桶数 4–48、桶宽 = 总时长/桶数，报告写 distribution_bucket_sec，前后端刻度/筛选统一用它；柱顶标段数）。
- 播放器：原生 `<audio>` 封装，片段统一 m4a/AAC；进度条标记真实事件区间与留白。
- 移动优先 320–430 px、触控目标 ≥44 px；深色模式跟随系统（第二版）。

## 9. 版本范围

- **第一版**：F1–F9、F11、F12、F14。
- **第二版**：F10、F13、F15、深色模式、多晚趋势图、片段批量导出。
- **不做**：见功能设计文档 §10.3。

## 10. 风险与待实测

1. YAMNet 远场录音检出效果（AudioSet 以近场为主）——M1 合成夜实测纯模型检出率仅 ~20–27%，需融合 DSP 才达标；真实整夜录音仍需精调；
2. CPU 吞吐：实测 8h ≈ 10.7 分钟（32 核），达标；tflite-runtime + numpy<2 组合已验证；
3. **内存占用**：DSP 已改分块流式滤波，8h 峰值由 14GB 降至约 3.9GB（可部署于 ≥8GB 内存主机）；
4. 融合权重 0.4 与三档阈值基于合成数据标定，真实录音可能需微调；
5. Kaggle 数据集许可证（仅用于内部标定与测试，不随产品分发）；
6. 大文件磁盘策略（2 GB 上限 × 30 天保留）。

## 11. 开发与实验环境（约束）

- **所有测试与实验一律在服务器上执行**，本地（Windows 开发机）不运行任何实验，包括：数据集标定、模型评估、合成测试集生成、吞吐基准、分析流水线试跑。
- 服务器连接方式：`ssh your-server`（SSH 别名）。
- 本地仅用于：代码编辑、版本控制（git）、文档。
- 数据集与模型权重需在服务器上可用；本地 `data/datasets/` 中的副本仅用于传输与留档，不在本地跑实验。
- 服务器环境：AutoDL 容器（32 核 / 251GB / 数据盘 `/root/autodl-tmp` 50GB / 无 GPU，纯 CPU 推理）；Python 用 conda 环境 `snore`（python 3.11），ffmpeg 4.4 已装；实验目录 `/root/autodl-tmp/snore-web/`。
- **服务器访问 GitHub / HuggingFace 需走 AutoDL 学术加速**（参照 [官方文档](https://autodl.com/docs/network_turbo/)）：终端里先 `source /etc/network_turbo`（对 github.com、huggingface.co 生效），用完后 `unset http_proxy && unset https_proxy`；备选镜像：HuggingFace 用 `https://hf-mirror.com/`，GitHub 用 ghproxy.link。
