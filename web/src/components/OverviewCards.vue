<script setup lang="ts">
import type { ReportData } from "../types";
import { fmtDuration, fmtRatio } from "../utils";

defineProps<{ report: ReportData }>();

function savedText(r: ReportData): string {
  const t = fmtDuration(r.cards.saved_clip_sec);
  return r.cards.save_limited ? `${t}（受上限限制）` : `${t}（全部）`;
}
</script>

<template>
  <div class="row" style="flex-wrap: wrap; margin: 12px 0">
    <div v-for="c in [
        { label: '有效监测时长', value: fmtDuration(report.cards.valid_duration_sec) },
        { label: '疑似鼾声累计时长', value: report.cards.total_event_sec > 0 ? fmtDuration(report.cards.total_event_sec) : '0 分钟' },
        { label: '疑似鼾声占比', value: report.cards.event_count > 0 ? fmtRatio(report.cards.event_ratio) : '0%' },
        { label: '事件段数', value: `${report.cards.event_count} 段` },
        { label: '实际保存的录音', value: savedText(report) },
      ]" :key="c.label" class="card"
      style="flex: 1 1 30%; min-width: 150px; margin: 6px; text-align: center">
      <div class="aux">{{ c.label }}</div>
      <div style="font-size: 28px; line-height: 1.2; font-weight: 600; margin: 6px 0 2px">{{ c.value }}</div>
    </div>
  </div>
</template>
