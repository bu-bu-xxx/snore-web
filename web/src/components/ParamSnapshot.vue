<script setup lang="ts">
import type { ReportData } from "../types";

defineProps<{ report: ReportData }>();

const LABELS: Record<string, string> = {
  sensitivity: "灵敏度档位",
  clip_save_limit_min: "保存上限（分钟）",
  clip_padding_sec: "片段前后留白（秒）",
  clip_merge_gap_sec: "片段合并间隔（秒）",
  keep_original: "保留原始录音",
  sleep_time: "入睡时间",
};

const FLAG: Record<string, string> = {
  default: "默认值",
  user: "你修改过",
  clamped: "已按部署者限制调整",
};

const TIER: Record<string, string> = { low: "低", standard: "标准", high: "高" };

function fmt(k: string, v: string | number | boolean): string {
  if (k === "sensitivity") return TIER[String(v)] ?? String(v);
  if (k === "keep_original") return v ? "开" : "关";
  if (k === "clip_save_limit_min") return v === 0 ? "不限" : `${v} 分钟`;
  return String(v);
}
</script>

<template>
  <div class="card">
    <h2 style="margin-top: 0">本次参数快照</h2>
    <table class="config">
      <tbody>
        <tr v-for="(p, k) in report.params" :key="k">
          <td style="width: 45%">{{ LABELS[k] ?? k }}</td>
          <td>
            {{ fmt(k, p.value) }}
            <span v-if="p.locked" class="aux">（由部署者固定）</span>
            <span v-else class="aux">（{{ FLAG[p.flag] ?? p.flag }}）</span>
          </td>
        </tr>
      </tbody>
    </table>
    <p class="aux" style="margin-bottom: 0">
      留白、合并间隔、保存上限、保留原始录音如需修改，需要重新上传。
    </p>
  </div>
</template>
