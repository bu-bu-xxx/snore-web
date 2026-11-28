<script setup lang="ts">
import { onMounted, ref } from "vue";
import { api } from "../api";
import type { EventItem } from "../types";
import { fmtRange } from "../utils";

const props = defineProps<{ jobId: string; filter?: { start: number; end: number } | null }>();
const emit = defineEmits<{ (e: "play", ev: EventItem): void; (e: "stats", counts: Record<string, number>): void }>();

const events = ref<EventItem[]>([]);
const total = ref(0);
const offset = ref(0);
const loading = ref(false);

async function loadMore(reset = false) {
  if (loading.value) return;
  loading.value = true;
  if (reset) {
    events.value = [];
    offset.value = 0;
  }
  const res = await api.getEvents(props.jobId, offset.value, 500);
  total.value = res.total;
  events.value.push(...res.events);
  offset.value += res.events.length;
  loading.value = false;
  emitStats();
}

function emitStats() {
  const counts = { "是": 0, "不是": 0, "不确定": 0, 未复核: 0 };
  for (const e of events.value) counts[e.review ?? "未复核"]++;
  emit("stats", { ...counts, reviewed: counts["是"] + counts["不是"] + counts["不确定"], loaded: events.value.length });
}

async function review(ev: EventItem, v: "是" | "不是" | "不确定") {
  await api.setReview(props.jobId, ev.id, v);
  ev.review = v;
  emitStats();
}

const visible = () =>
  props.filter
    ? events.value.filter((e) => e.start_sec < props.filter!.end && e.end_sec > props.filter!.start)
    : events.value;

onMounted(() => loadMore(true));
</script>

<template>
  <div class="card" style="padding: 0">
    <div v-for="ev in visible()" :key="ev.id" class="list-item" style="padding: 10px 16px">
      <div class="row-between">
        <span class="mono">{{ fmtRange(ev.start_sec, ev.end_sec) }}</span>
        <span style="display: flex; gap: 8px">
          <button v-if="ev.clip_id && !ev.clip_missing" class="btn btn-text" @click="emit('play', ev)">回听</button>
          <span v-else-if="ev.clip_missing" class="aux">该片段未保存成功（不等于未检测到）</span>
          <span v-else class="aux">未保存录音，仅统计</span>
        </span>
      </div>
      <p class="aux" style="margin: 2px 0">
        该段模型分数 {{ ev.peak_score.toFixed(2) }}，判定为疑似。起止时间存在约 ±0.5 秒不确定度。
      </p>
      <div class="review">
        <button :class="{ 'on-yes': ev.review === '是' }" @click="review(ev, '是')">是鼾声</button>
        <button :class="{ 'on-no': ev.review === '不是' }" @click="review(ev, '不是')">不是鼾声</button>
        <button :class="{ 'on-unknown': ev.review === '不确定' }" @click="review(ev, '不确定')">不确定</button>
      </div>
    </div>
    <p v-if="visible().length === 0" class="aux" style="padding: 12px 16px">没有符合条件的事件。</p>
    <div v-if="offset < total" style="padding: 8px 16px 16px">
      <button class="btn btn-outline" style="width: 100%" @click="loadMore()">加载更多（已显示 {{ offset }} / {{ total }}）</button>
    </div>
  </div>
</template>
