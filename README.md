# 鼾声记录 · snore-web

用手机录下整夜声音，在浏览器里上传，自动找出**疑似鼾声**的时段——给出时长、占比、整夜分布，以及**可以逐段回听并复核**的片段。

自托管 · 无需注册 · 录音只留在你自己的机器上。

<p align="center">
  <img src="docs/images/hero-report.png" width="640" alt="报告页：疑似鼾声统计、完整性提示与整夜时间轴">
</p>

<p align="center">
  <img alt="Python" src="https://img.shields.io/badge/Python-3.11-3776AB?logo=python&logoColor=white">
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-0.110+-009688?logo=fastapi&logoColor=white">
  <img alt="Vue" src="https://img.shields.io/badge/Vue-3-42B883?logo=vuedotjs&logoColor=white">
  <img alt="YAMNet" src="https://img.shields.io/badge/检测-YAMNet%20TFLite-FF6F00">
  <img alt="Docker" src="https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white">
  <img alt="License" src="https://img.shields.io/badge/license-MIT-blue">
</p>

> 下面的截图使用一段 **2 分钟的自录样本**演示（音频本身不入库，见 [隐私设计](#隐私设计)）。

---

## 功能展示

### 1 · 录音指引、上传与本次参数

<p align="center">
  <img src="docs/images/feature-upload.png" width="380" alt="首页：录音指引、选择文件、本次参数">
</p>

- **① 录音指引**：怎么录、放哪、录多久，一键复制清单。
- **② 上传录音**：m4a / wav / mp3 / aac / ogg，断点续传（刷新页面、重启服务都能接着传）。
- **③ 本次参数**：灵敏度、保存上限、留白等可在分析前调整；也可以由部署者锁定。

### 2 · 上传完成后再「开始分析」

<table>
  <tr>
    <td align="center" width="50%"><img src="docs/images/feature-confirm.png" width="340" alt="上传完成，等待点击开始分析"></td>
    <td align="center" width="50%"><img src="docs/images/feature-progress.png" width="340" alt="四阶段分析进度"></td>
  </tr>
  <tr>
    <td align="center"><sub>上传完成不会自动分析：点「开始分析」才开始，参数在点击时定格</sub></td>
    <td align="center"><sub>四阶段进度（准备音频 → 识别声音 → 整理片段 → 生成报告），离开页面不影响分析</sub></td>
  </tr>
</table>

### 3 · 整夜时间轴与分布图

<p align="center">
  <img src="docs/images/feature-timeline.png" width="420" alt="完整性提示、整夜时间轴与分布直方图">
</p>

- **① 完整性提示**：削波、电平过低、长段静音、时长不符等，提醒你这晚的录音质量。
- **② 整夜时间轴**：每个色块是一段疑似鼾声，颜色深浅表示峰值分数，点击即可回听；支持全夜 / 2 小时 / 1 小时缩放。
- **③ 分布直方图**：按录音时长自动分桶，看集中在哪个时段；点柱子可筛选下方事件列表。

### 4 · 事件回听与人工复核

<p align="center">
  <img src="docs/images/feature-events.png" width="380" alt="事件列表：回听、复核标记与固定播放器">
</p>

- **① 回听**：每个事件都能直接播放对应片段（含前后留白，支持区间播放与 ±5 秒跳转）。
- **② 复核标记**：是鼾声 / 不是鼾声 / 不确定——按你的实际听感纠正模型的判断。
- **③ 固定播放器**：显示录音内时间、片段区间、包含几段事件与峰值分数。

### 5 · 历史记录、配置与深色模式

<table>
  <tr>
    <td align="center" width="50%"><img src="docs/images/feature-history.png" width="340" alt="历史记录：有效时长、疑似时长、占比"></td>
    <td align="center" width="50%"><img src="docs/images/feature-config.png" width="340" alt="说明页：当前生效配置（只读）"></td>
  </tr>
  <tr>
    <td align="center"><sub>历史记录：时长短于 1 分钟也显示秒级；可按保留期自动清理、随时删除</sub></td>
    <td align="center"><sub>说明页展示部署者配置（灵敏度、时长限制、保留期、口令…），普通使用者无需改配置</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/images/feature-dark.png" width="300" alt="深色模式下的报告页">
  <br>
  <sub>深色模式：跟随系统，无需设置</sub>
</p>

---

## 快速开始

**前置**：Python 3.11、`ffmpeg` + `ffprobe` 在 PATH（片段裁剪与时长校验）、Node.js（构建前端，可选用 Docker）。

### 1. 获取代码与模型

```bash
git clone https://github.com/bubulamb/snore-web.git
cd snore-web
```

把 **YAMNet** TFLite 模型放到 `models/yamnet.tflite`（约 4 MB，Apache-2.0）：

- Kaggle Models：<https://www.kaggle.com/models/google/yamnet/tfLite/classification-tflite/1>
- 下载后取其中的 `yamnet.tflite` 重命名放入 `models/`；同页的 `yamnet_class_map.csv` 可选（不放时自动从模型内标签表读取 "Snoring" 类别）。

### 2. 配置

```bash
cp config/deployer.example.conf config/deployer.conf
```

`config/deployer.conf` 是部署者的真实配置（可能含口令），已被 `.gitignore` 排除，**不要提交**。

### 3. 启动

**Docker（推荐）**——镜像只含后端，前端构建产物通过卷挂载：

```bash
cd web && npm install && npm run build && cd ..
docker compose up -d --build
```

打开 <http://localhost:8000>。

**本地 Python**（Linux / macOS）：

```bash
python3.11 -m venv .venv
source .venv/bin/activate            # Windows: .venv\Scripts\activate
pip install -r server/requirements.txt
cd server
python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

> **Windows 提示**：官方 `tflite-runtime` 只发布 Linux wheel。Windows 本地运行时可用
> [`ai-edge-litert`](https://pypi.org/project/ai-edge-litert/)（Google 官方维护，同一 TFLite 引擎）
> 提供等价的 `tflite_runtime` 入口——本 README 的截图就是在 Windows 上这样跑通验证的。

没有 `web/dist` 时服务仍可运行（仅 API，无界面）；改完前端需要重新 `npm run build`。

---

## 配置（`config/deployer.conf`）

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `sensitivity` | `standard` | 默认灵敏度档位：`low` / `standard` / `high` |
| `min_duration_min` / `max_duration_min` | `10` / `840` | 单文件时长上下限（分钟），840 = 14 小时 |
| `max_file_mb` | `2048` | 单文件大小上限 |
| `allowed_formats` | `m4a,wav,mp3,aac,ogg` | 允许的音频格式 |
| `clip_padding_sec` / `clip_merge_gap_sec` | `1` / `1` | 片段前后留白、事件合并间隔（秒） |
| `clip_save_limit_min` | `0` | 每晚保存片段的时长上限，0 = 不限 |
| `retention_days` | `30` | 记录保留天数：7 / 30 / 90 / 0（永久） |
| `keep_original` | `false` | 是否保留原始录音（默认分析完即删） |
| `access_password` | 空 | 口令保护，空 = 关闭 |
| `allow_export` / `allow_review` / `allow_recalc` | `true` / `true` / `false` | 导出 / 复核 / 调参重算开关 |
| `dark_mode` | `auto` | 深色模式：`off` / `on` / `auto` |
| `locked.<键>` | — | 锁定某项，前端置灰并显示"由部署者固定" |

完整样例见 [`config/deployer.example.conf`](config/deployer.example.conf)。修改配置后重启服务生效（v1 不做热重载）。

---

## 隐私设计

- **数据不出本机**：SQLite + 本地文件系统，无账号体系、无云服务、无第三方统计/追踪脚本。
- **原始录音默认不保留**：分析完成后即删除（`keep_original = true` 才保留）。
- **随时可删**：报告、统计与片段可在历史页删除；`retention_days` 到期自动清理。
- **可选口令保护**：`access_password` 启用后全站需登录（HttpOnly Cookie）。
- **仓库不含录音**：`.gitignore` 排除了音频、`data/`、`models/` 与真实配置；本文截图来自一段 2 分钟自录样本，音频文件不入库。

---

## 技术栈

| 层 | 选型 |
| --- | --- |
| 后端 | Python 3.11 · FastAPI · NumPy · PyAV · TFLite（YAMNet） |
| 前端 | Vue 3 · Vite · TypeScript · Pinia · ECharts · tus-js-client |
| 存储 | SQLite（WAL）+ 本地文件系统（音频不入 BLOB） |
| 部署 | Docker 单容器 / docker compose |

## 目录结构

```
snore-web/
├─ web/            Vue3 前端（5 个页面：首页 / 进度 / 报告 / 历史 / 说明）
├─ server/         FastAPI 后端 + 分析引擎（app/ 与 snore_engine/）
├─ config/         deployer.example.conf 配置样例
├─ docs/           设计文档、开发计划、实验记录与截图
├─ scripts/        评估 / 测试 / 维护脚本
├─ models/         yamnet.tflite（不入库）
├─ data/           运行时数据：SQLite、上传、报告与片段（不入库）
└─ tests/fixtures/ 本地测试音频样例（不入库）
```

## 文档

- [功能设计文档](docs/鼾声Web版-功能设计文档.md)——只描述"用户能看到、能做什么"
- [项目启动设计提示词（工程侧）](docs/鼾声Web版-项目启动设计提示词.md)——技术口径与数值定义
- [开发计划](docs/开发计划.md)——选型决策、里程碑、已知问题
- [M1 实验记录](docs/M1实验记录.md)——模型标定与实测数据
- [开发说明](docs/README-开发说明.md)——目录结构、本地运行与前端自检脚本

## 免责声明

本工具用于观察自身睡眠时段的**疑似鼾声**，输出仅供参考：它不做睡眠分期、不判断呼吸暂停、不提供任何疾病风险或医疗结论，不能替代专业睡眠检查。

## 许可证

[MIT](LICENSE) © bubulamb

声音检测使用 [YAMNet](https://www.kaggle.com/models/google/yamnet)（Apache-2.0）。
