<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import * as echarts from "echarts";

const props = defineProps<{ buckets: number[]; counts?: number[]; durationSec: number }>();
const emit = defineEmits<{ (e: "select", start: number, end: number): void }>();

const el = ref<HTMLDivElement>();
let chart: echarts.ECharts | null = null;

function build() {
  if (!el.value) return;
  chart = echarts.init(el.value);
  render();
  chart.on("click", (p) => {
    const i = p.dataIndex;
    emit("select", i * 1800, (i + 1) * 1800);
  });
}

function render() {
  if (!chart) return;
  const n = props.buckets.length;
  chart.setOption({
    animation: false,
    grid: { left: 8, right: 8, top: 8, bottom: 24 },
    xAxis: {
      type: "category",
      data: Array.from({ length: n }, (_, i) => (i % 2 === 0 ? String(i * 0.5) : "")),
      axisLabel: { formatter: (v: string) => (v ? `${v} 小时` : "") },
      axisTick: { show: false }, splitLine: { show: false },
    },
    yAxis: { type: "value", show: false },
    series: [
      {
        type: "bar",
        data: props.buckets,
        itemStyle: { color: "rgba(59,91,219,0.7)" },
        barMaxWidth: 10,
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

watch(() => props.buckets, render, { deep: true });
onMounted(build);
onBeforeUnmount(() => chart?.dispose());
</script>

<template>
  <div>
    <h2>分布图（30 分钟一桶）</h2>
    <div ref="el" class="chart" style="height: 150px"></div>
    <p class="aux">柱高 = 该 30 分钟内的疑似时长；点击某桶可过滤下方事件列表。</p>
  </div>
</template>
