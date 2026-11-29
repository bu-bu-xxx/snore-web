<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from "vue";
import type { EventItem } from "../types";
import { fmtClock } from "../utils";

const props = defineProps<{
  clipUrl: string | null;
  event: EventItem | null;
  sleepTime?: string | null;
}>();

const audio = ref<HTMLAudioElement>();
const playing = ref(false);
const current = ref(0);
let timer: number | undefined;

function tick() {
  if (audio.value) current.value = audio.value.currentTime;
}

watch(
  () => props.clipUrl,
  async (u) => {
    // <audio> 在 v-if="clipUrl" 里，watcher 默认在渲染前触发，必须等 DOM 更新后再取元素。
    await nextTick();
    if (u && audio.value) {
      audio.value.src = u;
      audio.value.load();
      audio.value.play().then(() => (playing.value = true)).catch(() => (playing.value = false));
    }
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
}

function onTime() {
  playing.value = !audio.value?.paused;
  current.value = audio.value?.currentTime ?? 0;
  if (timer) window.clearInterval(timer);
  if (playing.value) timer = window.setInterval(tick, 250);
}

onBeforeUnmount(() => {
  if (timer) window.clearInterval(timer);
});

function clockNow(): string {
  if (props.sleepTime && props.event) {
    const [h, m] = props.sleepTime.split(":").map(Number);
    const s = (h * 3600 + m * 60 + props.event.start_sec + current.value) % 86400;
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
          录音内 {{ fmtClock((event?.start_sec ?? 0) + current) }}<template v-if="clockNow()">（{{ clockNow() }}）</template>
        </span>
      </div>
      <audio ref="audio" style="width: 100%" @play="onTime" @pause="onTime" @ended="onTime"></audio>
      <p v-if="event" class="aux" style="margin: 2px 0 0">
        {{ fmtClock(event.start_sec) }} – {{ fmtClock(event.end_sec) }}，{{ Math.round(event.end_sec - event.start_sec) }} 秒，峰值 {{ event.peak_score.toFixed(2) }}
        · 含前后留白
      </p>
    </div>
  </div>
</template>
