<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import * as echarts from "echarts";
import type { EventItem } from "../types";
import { fmtClock } from "../utils";

const props = defineProps<{
  events: EventItem[];
  durationSec: number;
  sleepTime?: string | null;
}>();

const emit = defineEmits<{ (e: "play", ev: EventItem): void }>();

const el = ref<HTMLDivElement>();
const zoom = ref<"all" | "2h" | "1h">("all");
let chart: echarts.ECharts | null = null;

function build() {
  if (!el.value || !props.durationSec) return;
  chart = echarts.init(el.value);
  render();
  chart.on("click", (p) => {
    const ev = (p.data as { _ev?: EventItem })._ev;
    if (ev) emit("play", ev);
  });
}

function t0() {
  const w = zoom.value === "2h" ? 7200 : zoom.value === "1h" ? 3600 : props.durationSec;
  return Math.max(0, props.durationSec - w);
}

function clockTick(sec: number): string {
  if (props.sleepTime) {
    const [h, m] = props.sleepTime.split(":").map(Number);
    const base = h * 3600 + m * 60;
    const s = (base + sec) % 86400;
    return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
  }
  return fmtClock(sec);
}

function render() {
  if (!chart) return;
  const start = t0();
  const end = props.durationSec;
  const span = end - start;
  const data = props.events
    .filter((e) => e.end_sec > start && e.start_sec < end)
    .map((e) => {
      const x0 = Math.max(e.start_sec, start);
      const x1 = Math.min(e.end_sec, end);
      const w = Math.max((x1 - x0) / span, 2 / 700);
      const opacity = 0.35 + 0.65 * Math.min(e.peak_score, 1);
      return { value: [(x0 - start) / span, (x1 - start) / span, opacity], _ev: e, itemStyle: { color: `rgba(59,91,219,${opacity})` } };
    });
  chart.setOption({
    animation: false,
    grid: { left: 8, right: 8, top: 6, bottom: 22 },
    xAxis: {
      type: "value", min: 0, max: 1, show: true, axisLabel: {
        formatter: (v: number) => clockTick(start + v * span),
      }, axisTick: { show: false }, splitLine: { show: false },
    },
    yAxis: { type: "value", min: 0, max: 1, show: false },
    series: [
      {
        type: "custom",
        renderItem: (_params: unknown, api: any) => {
          const [x0, x1, op] = api.value(0);
          const y0 = api.coord([x0, 0]);
          const y1 = api.coord([x1, 1]);
          return {
            type: "rect",
            shape: { x: y0[0], y: y1[1], width: Math.max(y1[0] - y0[0], 2), height: Math.max(y0[1] - y1[1], 2) },
            style: api.style({ fill: `rgba(59,91,219,${op})` }),
          };
        },
        encode: { x: 0, y: [1, 1] },
        data,
      },
    ],
  });
}

watch(() => [props.events, props.durationSec, zoom.value], render, { deep: true });

onMounted(build);
onBeforeUnmount(() => chart?.dispose());
</script>

<template>
  <div>
    <div class="row-between" style="margin-bottom: 4px">
      <h2 style="margin: 0">整夜时间轴</h2>
      <span style="display: flex; gap: 6px">
        <button v-for="z in [['all', '全夜'], ['2h', '2 小时'], ['1h', '1 小时']] as const" :key="z[0]" class="btn btn-text" :style="{ color: zoom === z[0] ? 'var(--primary)' : undefined }" @click="zoom = z[0]">
          {{ z[1] }}
        </button>
      </span>
    </div>
    <div v-if="events.length === 0" class="aux">本晚未检测到疑似鼾声</div>
    <div v-else ref="el" class="chart"></div>
    <p class="aux">点击色块回听该片段。色块深浅表示峰值分数高低。</p>
  </div>
</template>
