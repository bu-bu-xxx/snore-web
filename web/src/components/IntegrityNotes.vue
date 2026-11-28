<script setup lang="ts">
import type { ReportData } from "../types";

defineProps<{ report: ReportData }>();

const MAP: Record<string, { text: string; impact: string }> = {
  decode_errors: { text: "解码出现错误", impact: "相关时段可能缺失" },
  duration_mismatch: { text: "文件声明时长与实际不符", impact: "以实际分析时长为准" },
  low_level: { text: "录音电平过低", impact: "可能漏掉轻微鼾声" },
  clipping: { text: "录音存在削波", impact: "峰值附近判断可能偏差" },
  save_limit_reached: { text: "录音已按上限停止保存", impact: "识别统计未受影响" },
};

function rowText(code: string, detail: string): { text: string; impact: string } {
  if (code === "decode_errors") return { text: detail || "解码出现错误", impact: "相关时段可能缺失" };
  return MAP[code] ?? { text: code, impact: "" };
}
</script>

<template>
  <div class="card">
    <h2 style="margin-top: 0">这晚的记录是否完整</h2>
    <template v-if="report.integrity.length">
      <div v-for="f in report.integrity" :key="f.id" class="notice">
        <b>{{ rowText(f.code, f.detail).text }}</b>
        <span class="aux">——{{ rowText(f.code, f.detail).impact }}</span>
      </div>
    </template>
    <p v-else class="aux" style="margin: 4px 0">本晚未发现解码或保存异常</p>
  </div>
</template>
