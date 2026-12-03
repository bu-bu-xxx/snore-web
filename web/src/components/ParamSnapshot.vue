<script setup lang="ts">
import { computed, ref } from "vue";
import { useAppStore } from "../store";
import { fmtEngine } from "../utils";
import type { ReportData } from "../types";

const props = defineProps<{ report: ReportData }>();
const emit = defineEmits<{ (e: "recalc", tier: string): void }>();

const store = useAppStore();
const newTier = ref(props.report.tier);

const canRecalc = computed(() => store.config.allow_recalc?.value === true);
const originalAvailable = computed(() => props.report.original_available !== false);
const recalc = computed(() => (props.report as ReportData & { recalc?: { note: string; prev: { tier: string; event_count: number; total_event_sec: number }; now: { tier: string; event_count: number; total_event_sec: number } } }).recalc);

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
  clamped: "已按本机限制调整",
};

const TIER: Record<string, string> = { low: "低", standard: "标准", high: "高" };

function fmt(k: string, v: string | number | boolean): string {
  if (k === "sensitivity") return TIER[String(v)] ?? String(v);
  if (k === "keep_original") return v ? "开" : "关";
  if (k === "clip_save_limit_min") return v === 0 ? "不限" : `${v} 分钟`;
  return String(v);
}

function apply() {
  if (newTier.value !== props.report.tier) emit("recalc", newTier.value);
}
</script>

<template>
  <div class="card">
    <h2 style="margin-top: 0">本次参数快照</h2>
    <table class="config">
      <tbody>
        <tr>
          <td style="width: 45%">检测引擎</td>
          <td>{{ fmtEngine(report.engine) }}</td>
        </tr>
        <tr v-for="(p, k) in report.params" :key="k">
          <td style="width: 45%">{{ LABELS[k] ?? k }}</td>
          <td>
            {{ fmt(k, p.value) }}
            <span v-if="p.locked" class="aux">（由本机配置固定）</span>
            <span v-else class="aux">（{{ FLAG[p.flag] ?? p.flag }}）</span>
          </td>
        </tr>
      </tbody>
    </table>
    <p class="aux" style="margin-bottom: 0">
      留白、合并间隔、保存上限、保留原始录音如需修改，需要重新选择文件。
    </p>

    <template v-if="canRecalc">
      <h2>调整并重算</h2>
      <p class="aux">只改判定档位，重新整理事件；不会重新分析音频。</p>
      <p v-if="!originalAvailable" class="aux" style="color: var(--warn)">
        本应用默认不复制原始录音：重算会保留已有回听片段，但新增事件可能没有回听片段。
      </p>
      <div class="row">
        <div class="seg">
          <button v-for="t in ['low', 'standard', 'high']" :key="t" :class="{ on: newTier === t }" @click="newTier = t">
            {{ TIER[t] }}
          </button>
        </div>
        <button class="btn btn-outline" :disabled="newTier === report.tier" @click="apply">应用</button>
      </div>
      <div v-if="recalc" class="notice" style="margin-top: 8px">
        {{ recalc.note }}<br />
        <span class="aux">
          对比：{{ TIER[recalc.prev.tier] ?? recalc.prev.tier }}档 {{ Math.round(recalc.prev.total_event_sec / 60) }} 分钟 / {{ recalc.prev.event_count }} 段；
          当前 {{ TIER[recalc.now.tier] ?? recalc.now.tier }}档 {{ Math.round(recalc.now.total_event_sec / 60) }} 分钟 / {{ recalc.now.event_count }} 段（均未校准）
        </span>
      </div>
    </template>
  </div>
</template>
