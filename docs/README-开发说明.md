# 鼾声 Web 版（snore-web）｜开发说明

> 本文是原仓库 README 的开发向内容（目录结构、本地运行、前端自检等），保留作开发参考。
> 面向 GitHub 展示的版本见根目录 [README](../README.md)。

用手机录下整夜声音，通过浏览器上传，自动分析并生成一份**疑似鼾声记录报告**：统计数字、整夜分布、可回听的片段，以及用户自己可以纠正的复核标记。数据只留在自己部署的机器上，无需注册账号。

## 文档

- [功能设计文档](鼾声Web版-功能设计文档.md)（v1.1，只描述"用户能看到、能做什么"）
- [项目启动设计提示词（工程侧）](鼾声Web版-项目启动设计提示词.md)（v1.0，技术口径；冲突时数值以它为准）
- [开发计划](开发计划.md)（选型决策、里程碑状态、剩余事项）
- [M1 实验记录](M1实验记录.md)（标定数据与全部实测结果）

## 页面

| 页面 | 路径 |
| --- | --- |
| 首页 | `/` |
| 进度页 | `/jobs/{id}` |
| 报告页 | `/jobs/{id}/report` |
| 历史页 | `/history` |
| 说明页 | `/about` |

## 目录结构

| 目录 | 用途 |
| --- | --- |
| `docs/` | 设计文档与实验记录 |
| `web/` | Vue3 前端（5 页面，构建产物 `web/dist`） |
| `server/` | FastAPI 后端 + 分析引擎（`snore_engine` 包 + `app` 包） |
| `config/` | 部署者配置（L1）：复制 `deployer.example.conf` 为 `deployer.conf` 后修改 |
| `data/` | 运行时数据：SQLite、上传暂存、作业产物（记录/片段），不入库 |
| `models/` | `yamnet.tflite`（Apache-2.0）+ 类别映射表，不入库 |
| `scripts/` | 实验/评估/同步/部署脚本 |

## 运行（自托管）

前置：Python 3.11、ffmpeg、`models/yamnet.tflite`、可选 `web/dist`（前端构建）。

```bash
cd server
pip install -r requirements.txt          # numpy<2 / scipy / av / tflite-runtime / fastapi / uvicorn
python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

或 Docker（构建前先在 `web/` 执行 `npm install && npm run build`）：

```bash
docker compose up -d --build
```

环境变量（可选）：`SNORE_ROOT`、`SNORE_CONFIG`（L1 配置文件路径）、`SNORE_DB`。

配置文件 `config/deployer.conf`（参照 `deployer.example.conf`）：**修改后需重启服务生效**（v1 不做热重载）。与录音限制相关的键：

| 键 | 单位 | 含义 |
| --- | --- | --- |
| `min_duration_min` | 分钟 | 单文件时长下限，默认 10；`0` = 不限（仅建议测试时用） |
| `max_duration_min` | 分钟 | 单文件时长上限，默认 840（14 小时） |
| `max_file_mb` | MB | 单文件大小上限，默认 2048 |
| `allowed_formats` | 逗号分隔 | 允许的音频格式，默认 `m4a,wav,mp3,aac,ogg` |

说明页（`/about`）与首页录音指引会显示当前生效的时长上下限。

检测引擎固定为 **方案 A（纯 YAMNet 模型分数）**：A/B 实测已结束，融合引擎（A+B）不随产品启用（仅保留在历史实验记录里）。历史报告里仍会显示它当时用的引擎标签，方便对照。

## 实验约定

所有测试与实验在服务器上执行（`ssh your-server`），本地不运行任何实验；本地只做代码编辑、版本控制与文档。

## 前端自检（可选，需要本机有 Chrome/Edge）

```bash
node scripts/ui_check.mjs http://127.0.0.1:8000
```

用无头浏览器检查：首页/说明页折叠面板是否抖动、报告页时间轴与分布图是否真的画出来、点“回听”后音频是否真的加载、页面有无 JS 报错；不传 jobId 时自动从 `/api/history` 取最近一个“已完成且有事件”的任务。
