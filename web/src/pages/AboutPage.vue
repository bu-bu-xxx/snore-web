<script setup lang="ts">
import { onMounted } from "vue";
import { useAppStore } from "../store";
import { fmtEngine, fmtMinutes } from "../utils";

const store = useAppStore();

onMounted(() => store.loadConfig());

const LABELS: Record<string, string> = {
  sensitivity: "默认灵敏度档位",
  clip_save_limit_min: "默认保存上限（分钟）",
  clip_padding_sec: "默认留白（秒）",
  clip_merge_gap_sec: "默认合并间隔（秒）",
  retention_days: "记录保留天数",
  keep_original: "默认保留原始录音",
  max_file_mb: "单文件大小上限（MB）",
  min_duration_min: "录音时长下限",
  max_duration_min: "录音时长上限",
  allowed_formats: "允许的文件格式",
  allow_export: "允许导出报告",
  allow_review: "允许复核标记",
  allow_recalc: "允许调整参数重算",
  access_password: "口令保护",
  dark_mode: "深色模式",
  detection_engine: "检测引擎",
};

function fmt(k: string, v: string | number | boolean): string {
  if (typeof v === "boolean") return v ? "开" : "关";
  if (k === "sensitivity") return ({ low: "低", standard: "标准", high: "高" } as Record<string, string>)[String(v)] ?? String(v);
  if (k === "retention_days") return v === 0 ? "永久" : `${v} 天`;
  if (k === "clip_save_limit_min") return v === 0 ? "不限" : `${v} 分钟`;
  if (k === "min_duration_min" || k === "max_duration_min") return fmtMinutes(Number(v));
  if (k === "detection_engine") return fmtEngine(String(v));
  if (k === "access_password") return v ? "已启用" : "未启用";
  return String(v);
}
</script>

<template>
  <div class="page">
    <h1>说明与帮助</h1>

    <div class="card">
      <h2 style="margin-top: 0">这是什么，不是什么</h2>
      <p>
        上传整夜录音，自动找出<b>疑似鼾声</b>的时段，给出时长、占比、分布和可回听的片段。它不做睡眠分期，
        不判断呼吸暂停，不给出疾病风险或任何健康结论。
      </p>
      <h2>为什么叫"疑似"</h2>
      <p>
        判定由通用模型给出分数，再按阈值整理成时间段。它没有针对你的设备和你的声音校准过，
        只说明"这段声音很像鼾声"，不代表医学判断。
      </p>
      <h2>为什么有 ±0.5 秒误差</h2>
      <p>判定基于重叠的时间窗（每窗约 1 秒、每 0.5 秒判断一次），所以片段起止存在约 ±0.5 秒的不确定度。</p>
      <h2>"未校准"是什么意思</h2>
      <p>
        阈值是通用默认值，没有按你的设备和你本人的声音校准过；它只决定"什么分数算作疑似"，不改变模型本身。
      </p>
      <h2>数据在哪</h2>
      <p>
        数据只在这台服务器上。默认分析完成后删除原始录音；报告、统计和片段可随时在历史页删除。
      </p>
      <h2>模型与许可</h2>
      <p>声音检测基于 YAMNet（Apache-2.0 许可），配合低频信号启发式规则。</p>
    </div>

    <details class="card">
      <summary>当前生效配置（只读）</summary>
      <table class="config">
        <tbody>
          <tr v-for="(c, k) in store.config" :key="k">
            <td style="width: 50%">{{ LABELS[k] ?? k }}</td>
            <td>
              {{ fmt(k, c.value) }}
              <span v-if="c.locked" class="aux">（由部署者固定）</span>
            </td>
          </tr>
        </tbody>
      </table>
      <p class="aux">忘记口令：由部署者在服务器配置中重置。</p>
    </details>
  </div>
</template>
