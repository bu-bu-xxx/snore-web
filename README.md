# 鼾声记录 · snore-web

用手机录下整夜声音，上传后自动找出**疑似鼾声**的时段——给出时长、占比和整夜分布，还能逐段回听、按自己的听感纠正判断。

自托管 · 无需注册 · 录音只留在你自己的机器上。

<p align="center">
  <img src="docs/images/home.png" width="360" alt="首页：录音指引、上传录音与本次参数">
  <br>
  <sub>睡前放好手机录音，第二天上传，点「开始分析」</sub>
</p>

<p align="center">
  <img alt="Python" src="https://img.shields.io/badge/Python-3.11-3776AB?logo=python&logoColor=white">
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-0.110+-009688?logo=fastapi&logoColor=white">
  <img alt="Vue" src="https://img.shields.io/badge/Vue-3-42B883?logo=vuedotjs&logoColor=white">
  <img alt="YAMNet" src="https://img.shields.io/badge/检测-YAMNet%20TFLite-FF6F00">
  <img alt="Docker" src="https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white">
  <img alt="License" src="https://img.shields.io/badge/license-MIT-blue">
</p>

---

## 功能

### 自动分析，看得见进度

<p align="center">
  <img src="docs/images/progress.png" width="340" alt="分析进度：四阶段与进度条">
</p>

上传后自动完成 **准备音频 → 识别声音 → 整理片段 → 生成报告** 四个阶段；进度只增不减，分析期间可以离开页面，回来继续看。

### 一份能听、能改的疑似鼾声报告

<p align="center">
  <img src="docs/images/report.png" width="440" alt="疑似鼾声报告：统计卡片、整夜时间轴、分布图、事件列表与回听复核">
</p>

一页给全：

- **结论数字**：有效监测时长、疑似鼾声累计时长、占比、事件段数；
- **整夜时间轴**：色块深浅表示峰值分数，点击即可回听，支持全夜 / 2 小时 / 1 小时缩放；
- **分布图**：按录音时长自动分桶，看集中在哪个时段，点柱子可筛选下方事件；
- **逐段回听与复核**：每个事件都能播放对应片段，并标记「是鼾声 / 不是鼾声 / 不确定」；
- **可带走**：报告导出 JSON、事件导出 CSV；也能按档位调参重算（不重新分析音频）。

### 每晚记录自动汇总

<p align="center">
  <img src="docs/images/history.png" width="320" alt="历史记录：每晚的疑似鼾声时长与占比">
</p>

每晚一条记录：有效时长、疑似时长、占比、异常提示；到期按保留期自动清理，也可随时手动删除。

---

## 快速开始

**前置**：Python 3.11、`ffmpeg` + `ffprobe` 在 PATH（片段裁剪与时长校验）、Node.js（构建前端）。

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

`config/deployer.conf` 是部署者的真实配置（可能含口令），已被 `.gitignore` 排除，**不要提交**。灵敏度、录音时长上下限、片段保存上限、保留天数、口令保护等都在这里配置，键名与默认值见样例文件。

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
> 提供等价的 `tflite_runtime` 入口——上面的截图就是在 Windows 上这样跑通后截的。

没有 `web/dist` 时服务仍可运行（仅 API，无界面）；改完前端需要重新 `npm run build`。

---

## 隐私设计

- **数据不出本机**：SQLite + 本地文件系统，无账号体系、无云服务、无第三方统计/追踪脚本。
- **原始录音默认不保留**：分析完成后即删除（`keep_original = true` 才保留）。
- **随时可删**：报告、统计与片段可在历史页删除；`retention_days` 到期自动清理。
- **可选口令保护**：`access_password` 启用后全站需登录（HttpOnly Cookie）。
- **仓库不含录音**：`.gitignore` 排除了音频、`data/`、`models/` 与真实配置；截图来自一段 2 分钟自录样本，音频文件不入库。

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
├─ web/            Vue3 前端（首页 / 进度 / 报告 / 历史 / 说明）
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
