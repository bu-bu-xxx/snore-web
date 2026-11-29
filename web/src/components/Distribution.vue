<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import * as echarts from "echarts";
import { fmtBucketSpan, fmtClock } from "../utils";

const props = defineProps<{
  buckets: number[];
  counts?: number[];
  durationSec: number;
  /** 每根柱代表的录音时长（秒）：由报告给出，旧报告按 时长/柱数 推算 */
  bucketSec: number;
}>();

const emit = defineEmits<{ (e: "select", start: number, end: number): void }>();

const el = ref<HTMLDivElement>();
let chart: echarts.ECharts | null = null;

function axisText(sec: number): string {
  const span = props.bucketSec;
  if (span >= 3600) {
    const h = sec / 3600;
    return `${Number.isInteger(h) ? h : h.toFixed(1)} 小时`;
  }
  if (span >= 60) {
    const m = sec / 60;
    return `${Number.isInteger(m) ? m : m.toFixed(1)} 分`;
  }
  return fmtClock(sec).slice(3); // 短录音（每柱 < 1 分钟）显示 mm:ss
}

function build() {
  if (!el.value) return;
  chart = echarts.init(el.value);
  render();
  chart.on("click", (p) => {
    const i = p.dataIndex;
    const start = i * props.bucketSec;
    emit("select", start, Math.min(props.durationSec, start + props.bucketSec));
  });
}

function render() {
  if (!chart) return;
  const n = props.buckets.length;
  const step = Math.max(1, Math.ceil(n / 8));
  const labels = Array.from({ length: n }, (_, i) => (i % step === 0 ? String(+(i * props.bucketSec).toFixed(2)) : ""));
  chart.setOption({
    animation: false,
    grid: { left: 8, right: 8, top: 8, bottom: 24 },
    xAxis: {
      type: "category",
      data: labels,
      axisLabel: { formatter: (v: string) => (v ? axisText(Number(v)) : ""), interval: 0 },
      axisTick: { show: false },
      splitLine: { show: false },
    },
    yAxis: { type: "value", show: false },
    series: [
      {
        type: "bar",
        data: props.buckets,
        itemStyle: { color: "rgba(59,91,219,0.7)" },
        barMaxWidth: 24,
        label: {
          show: true,
          position: "top",
          fontSize: 10,
          color: "var(--text-secondary)",
          formatter: (p: { dataIndex: number }) =>
            props.counts?.[p.dataIndex] ? String(props.counts[p.dataIndex]) : "",
        },
      },
    ],
  });
}

watch(() => [props.buckets, props.bucketSec], render, { deep: true });
onMounted(build);
onBeforeUnmount(() => chart?.dispose());
</script>

<template>
  <div>
    <h2>分布图（每根柱 {{ fmtBucketSpan(bucketSec) }}）</h2>
    <div ref="el" class="chart" style="height: 150px"></div>
    <p class="aux">柱高 = 该时间段内的疑似时长；点击某柱可过滤下方事件列表。</p>
  </div>
</template>
