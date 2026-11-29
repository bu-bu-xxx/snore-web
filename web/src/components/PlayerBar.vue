<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import type { EventItem } from "../types";
import { fmtClock } from "../utils";

const props = defineProps<{
  clipUrl: string | null;
  event: EventItem | null;
  sleepTime?: string | null;
  /** 该片段里合并了几段事件（用于说明"合并片段含 N 段"） */
  clipEventCount?: number;
}>();

const emit = defineEmits<{ (e: "progress", position: number): void }>();

const audio = ref<HTMLAudioElement>();
const playing = ref(false);
const current = ref(0);
let timer: number | undefined;

// 片段在整晚录音里的起点（新接口返回 clip_start_sec；旧数据退化为按事件起点）
const clipStart = computed(() => props.event?.clip_start_sec ?? 0);
const clipEnd = computed<number | null>(() => props.event?.clip_end_sec ?? null);
const absPosition = computed(() => clipStart.value + current.value);

const clipRangeText = computed(() => {
  if (!props.event) return "";
  return clipEnd.value !== null
    ? `${fmtClock(clipStart.value)} – ${fmtClock(clipEnd.value)}`
    : `${fmtClock(clipStart.value)} 起`;
});

function tick() {
  if (audio.value) current.value = audio.value.currentTime;
  emit("progress", absPosition.value);
}

watch(
  () => [props.clipUrl, props.event?.id] as const,
  async ([url]) => {
    // <audio> 在 v-if="clipUrl" 里，watcher 默认在渲染前触发，必须等 DOM 更新后再取元素。
    await nextTick();
    if (!url || !audio.value) return;
    const ev = props.event;
    const start = ev?.clip_start_sec ?? 0;
    // 播放位置从"所选事件"开始（同一片段可能合并了多段事件，不能从片段开头算起）
    const seekTo = ev ? Math.max(0, ev.start_sec - start) : 0;
    audio.value.src = url;
    audio.value.load();
    audio.value.currentTime = seekTo;
    current.value = seekTo;
    emit("progress", start + seekTo);
    audio.value.play().then(() => (playing.value = true)).catch(() => (playing.value = false));
  }
);

function toggle() {
  if (!audio.value) return;
  if (playing.value) {
    audio.value.pause();
    playing.value = false;
  } else {
    audio.value.play().then(() => (playing.value = true));
  }
}

function skip(d: number) {
  if (!audio.value) return;
  audio.value.currentTime = Math.max(0, audio.value.currentTime + d);
  current.value = audio.value.currentTime;
  emit("progress", absPosition.value);
}

function onTime() {
  playing.value = !audio.value?.paused;
  current.value = audio.value?.currentTime ?? 0;
  if (timer) window.clearInterval(timer);
  if (playing.value) timer = window.setInterval(tick, 250);
  emit("progress", absPosition.value);
}

onBeforeUnmount(() => {
  if (timer) window.clearInterval(timer);
});

function clockNow(): string {
  if (props.sleepTime && props.event) {
    const [h, m] = props.sleepTime.split(":").map(Number);
    const s = (h * 3600 + m * 60 + absPosition.value) % 86400;
    return fmtClock(s);
  }
  return "";
}
</script>

<template>
  <div v-if="clipUrl" class="player">
    <div class="inner">
      <div class="row" style="gap: 4px">
        <button class="btn btn-text" @click="skip(-5)">后退 5 秒</button>
        <button class="btn btn-primary" style="min-width: 64px" @click="toggle">{{ playing ? "暂停" : "播放" }}</button>
        <button class="btn btn-text" @click="skip(5)">前进 5 秒</button>
        <span class="aux mono" style="margin-left: auto">
          录音内 {{ fmtClock(absPosition) }}<template v-if="clockNow()">（{{ clockNow() }}）</template>
        </span>
      </div>
      <audio ref="audio" style="width: 100%" @play="onTime" @pause="onTime" @ended="onTime" @loadedmetadata="onTime"></audio>

      <p v-if="event" class="aux" style="margin: 2px 0 0">
        片段 {{ clipRangeText }}<template v-if="clipEventCount"> · 含 {{ clipEventCount }} 段</template>
        · 峰值 {{ event.peak_score.toFixed(2) }}
      </p>
      <p v-if="event" class="aux" style="margin: 2px 0 0">
        「{{ fmtClock(event.start_sec) }} – {{ fmtClock(event.end_sec) }}」是这段疑似鼾声在整晚录音里的位置；
        播放的是包含它的片段（含前后留白，片段可能同时含多段）。
      </p>
    </div>
  </div>
</template>
