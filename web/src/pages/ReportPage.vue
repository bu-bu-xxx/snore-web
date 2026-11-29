<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute } from "vue-router";
import { api } from "../api";
import { useAppStore } from "../store";
import { fmtClock, fmtClockRound } from "../utils";
import type { EventItem, ReportData } from "../types";
import OverviewCards from "../components/OverviewCards.vue";
import IntegrityNotes from "../components/IntegrityNotes.vue";
import Timeline from "../components/Timeline.vue";
import Distribution from "../components/Distribution.vue";
import EventList from "../components/EventList.vue";
import PlayerBar from "../components/PlayerBar.vue";
import ParamSnapshot from "../components/ParamSnapshot.vue";

const route = useRoute();
const jobId = String(route.params.id);
const store = useAppStore();

const report = ref<ReportData | null>(null);
const allEvents = ref<EventItem[]>([]);
const errorMsg = ref("");
const currentClip = ref<{ url: string; ev: EventItem } | null>(null);
/** 播放器当前在整晚录音里的位置（秒），用于时间轴上的播放指示线 */
const playhead = ref<number | null>(null);
const filter = ref<{ start: number; end: number } | null>(null);
const stats = ref<Record<string, number>>({});

const configLoaded = computed(() => Object.keys(store.config).length > 0);

/** 分布图每根柱代表的时长：新报告由后端给（按总时长灵活划分），旧报告按 时长/柱数 推算 */
const bucketSec = computed(() => {
  const r = report.value;
  if (!r) return 0;
  const n = r.distribution_30min?.length || 0;
  if (r.distribution_bucket_sec && r.distribution_bucket_sec > 0) return r.distribution_bucket_sec;
  return n > 0 ? r.duration_sec / n : 0;
});

/** 当前回听片段里合并了几段事件 */
const clipEventCount = computed(() => {
  const c = currentClip.value;
  if (!c) return 0;
  return allEvents.value.filter((e) => e.clip_id === c.ev.clip_id).length;
});

const sleepTime = computed(() => {
  const v = report.value?.params?.sleep_time?.value;
  return typeof v === "string" && v ? v : null;
});

const filteredEvents = computed(() =>
  filter.value
    ? allEvents.value.filter((e) => e.start_sec < filter.value!.end && e.end_sec > filter.value!.start)
    : allEvents.value
);

onMounted(async () => {
  try {
    report.value = await api.getReport(jobId);
    const res = await api.getEvents(jobId, 0, 10000);
    allEvents.value = res.events;
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : "无法读取报告";
  }
});

function play(ev: EventItem) {
  if (!ev.clip_id) return;
  currentClip.value = { url: api.clipUrl(jobId, ev.clip_id), ev };
  playhead.value = ev.start_sec;
}

function onPlaybackProgress(position: number) {
  playhead.value = position;
}

function onSelect(start: number, end: number) {
  filter.value = { start, end };
}

function onStats(s: Record<string, number>) {
  stats.value = s;
}

const recalcNote = ref("");
const recalcKey = ref(0);
async function onRecalc(tier: string) {
  try {
    await api.recalc(jobId, tier);
    recalcNote.value = "已按新参数重新整理事件（未重新分析音频）";
    for (let i = 0; i < 60; i++) {
      report.value = await api.getReport(jobId);
      if ((report.value as ReportData & { recalc?: unknown }).recalc) break;
      await new Promise((r) => setTimeout(r, 3000));
    }
    recalcKey.value++;
    const res = await api.getEvents(jobId, 0, 10000);
    allEvents.value = res.events;
    // 重算后旧的事件/片段引用可能已变化，清掉当前回听与播放位置
    currentClip.value = null;
    playhead.value = null;
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : "重算失败";
  }
}
</script>

<template>
  <div class="page page--wide">
    <template v-if="report">
      <div class="notice" style="border-left-color: var(--primary); margin-top: 12px">
        本报告为<b>疑似鼾声记录</b>，用于观察自身情况，不构成诊断，不能替代专业睡眠检查。<br />
        当前判定阈值状态：<b>未校准</b>（未按本机/本人校准；参考阈值为通用默认值）。
      </div>

      <OverviewCards :report="report" />
      <IntegrityNotes :report="report" />

      <div class="card">
        <Timeline :events="filteredEvents" :duration-sec="report.duration_sec" :sleep-time="sleepTime" :playhead="playhead" @play="play" />
        <Distribution :buckets="report.distribution_30min" :counts="report.distribution_counts_30min ?? []" :duration-sec="report.duration_sec" :bucket-sec="bucketSec" @select="onSelect" />
      </div>

      <h2>事件列表与复核</h2>
      <div v-if="filter" class="notice">
        当前按分布图筛选：整晚录音 {{ fmtClockRound(filter.start) }} – {{ fmtClockRound(filter.end) }}
        <button class="btn btn-text" @click="filter = null">清除筛选</button>
      </div>
      <EventList :key="recalcKey" :job-id="jobId" :filter="filter" @play="play" @stats="onStats" />

      <div class="card">
        <h2 style="margin-top: 0">复核统计</h2>
        <p>
          已复核 <b>{{ stats.reviewed ?? 0 }}</b> / 已加载 {{ stats.loaded ?? 0 }} ·
          是鼾声 {{ stats["是"] ?? 0 }} · 不是鼾声 {{ stats["不是"] ?? 0 }} · 不确定 {{ stats["不确定"] ?? 0 }}
        </p>
        <p class="aux" style="margin-bottom: 0">复核只覆盖你听过的片段，不代表整晚已确认。</p>
      </div>

      <ParamSnapshot :report="report" @recalc="onRecalc" />
      <div v-if="recalcNote" class="notice" style="border-left-color: var(--primary)">{{ recalcNote }}</div>

      <div v-if="configLoaded && store.config.allow_export?.value !== false" class="row" style="margin: 12px 0">
        <a class="btn btn-outline" :href="`/api/jobs/${jobId}/export.json`">导出报告 JSON</a>
        <a class="btn btn-outline" :href="`/api/jobs/${jobId}/export.csv`">导出事件 CSV</a>
      </div>

      <PlayerBar
        :clip-url="currentClip?.url ?? null"
        :event="currentClip?.ev ?? null"
        :sleep-time="sleepTime"
        :clip-event-count="clipEventCount"
        @progress="onPlaybackProgress"
      />
    </template>

    <p v-if="errorMsg" class="notice notice--danger">{{ errorMsg }}</p>
  </div>
</template>
