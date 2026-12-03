<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api } from "../api";
import type { JobInfo } from "../types";
import ProgressStages from "../components/ProgressStages.vue";
import { fmtDuration } from "../utils";

const route = useRoute();
const router = useRouter();
const jobId = String(route.params.id);

const job = ref<JobInfo | null>(null);
const analyzed = ref(0);
const total = ref(0);
const errorMsg = ref("");
const resumeBusy = ref(false);
const resumeError = ref("");
const fileInput = ref<HTMLInputElement | null>(null);
let timer: number | undefined;
let wakeLock: WakeLockSentinel | null = null;

const needsResume = computed(() => {
  const j = job.value;
  return !!j && (j.status === "paused" || (j.status === "failed" && j.resumable));
});

async function load() {
  try {
    const j = await api.getJob(jobId);
    job.value = j;
    if (j.duration_sec) {
      total.value = j.duration_sec;
      analyzed.value = (j.duration_sec * j.progress) / 100;
    }
    if (j.status === "done") router.replace(`/jobs/${jobId}/report`);
    if (j.status === "analyzing") await requestWakeLock();
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : "无法读取任务状态";
  }
}

async function requestWakeLock() {
  try {
    if (!("wakeLock" in navigator) || wakeLock) return;
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener("release", () => {
      wakeLock = null;
    });
  } catch {
    /* 用户未授权/系统不支持时静默 */
  }
}

async function releaseWakeLock() {
  try {
    await wakeLock?.release();
  } catch {
    /* ignore */
  }
  wakeLock = null;
}

function onVisibility() {
  if (document.visibilityState === "visible" && job.value?.status === "analyzing") void requestWakeLock();
}

onMounted(async () => {
  await load();
  timer = window.setInterval(load, 1000);
  document.addEventListener("visibilitychange", onVisibility);
});

onBeforeUnmount(() => {
  if (timer) window.clearInterval(timer);
  document.removeEventListener("visibilitychange", onVisibility);
  void releaseWakeLock();
});

async function cancel() {
  if (!confirm("取消后这次分析作废，需要重新选择文件。确定取消？")) return;
  try {
    await api.cancelJob(jobId);
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : "取消失败";
  }
  await releaseWakeLock();
  // 取消/放弃后直接回首页重新选文件，不停留在任务页。
  await router.replace("/");
}

function restart() {
  void releaseWakeLock();
  void router.replace("/");
}

function pickResumeFile() {
  resumeError.value = "";
  fileInput.value?.click();
}

async function onResumeFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = "";
  if (!f) return;
  resumeBusy.value = true;
  resumeError.value = "";
  try {
    await api.resumeJob(jobId, f);
    await load();
  } catch (e) {
    resumeError.value = e instanceof Error ? e.message : "继续分析失败";
  } finally {
    resumeBusy.value = false;
  }
}
</script>

<template>
  <div class="page">
    <h1>分析进度</h1>
    <div v-if="job" class="card">
      <ProgressStages :stage="job.stage" />
      <div class="progressbar" style="margin: 16px 0 8px">
        <div :style="{ width: job.progress + '%' }"></div>
      </div>
      <div class="row-between">
        <span class="aux">
          已分析 {{ fmtDuration(analyzed) }} / 共 {{ fmtDuration(total) }}
        </span>
        <span class="aux">{{ Math.round(job.progress) }}%</span>
      </div>
      <p v-if="job.status === 'queued'" class="aux">准备开始…</p>
      <p v-if="job.status === 'paused'" class="notice">
        上次分析被中断（已完成 {{ Math.round(job.progress) }}%）。保存的检查点还在，重新选择同一个文件即可从断点继续。
      </p>
      <p v-if="job.error" class="notice notice--danger">{{ job.error }}</p>

      <div v-if="needsResume" class="card" style="margin-top: 12px">
        <p class="aux" style="margin: 0 0 10px">
          请选择原来的录音文件（{{ job.filename }}）。只在本机读取，用于补齐临时音频并继续识别。
        </p>
        <input ref="fileInput" type="file" accept="audio/*,.m4a,.aac,.wav,.mp3,.ogg,.flac,.webm" style="display: none" @change="onResumeFile" />
        <button class="btn btn-primary" style="width: 100%" :disabled="resumeBusy" @click="pickResumeFile">
          {{ resumeBusy ? "正在继续…" : "选择同一文件继续分析" }}
        </button>
        <p v-if="resumeError" class="notice notice--danger" style="margin-top: 8px">{{ resumeError }}</p>
      </div>

      <div class="row" style="margin-top: 12px">
        <button v-if="job.status === 'analyzing' || job.status === 'queued'" class="btn btn-outline" @click="cancel">取消</button>
        <button v-if="job.status === 'failed' && !job.resumable" class="btn btn-primary" @click="restart">重新选择录音文件</button>
        <button v-if="job.status === 'paused' || (job.status === 'failed' && job.resumable)" class="btn btn-outline" @click="cancel">放弃这次分析</button>
        <button v-if="job.status === 'canceled'" class="btn btn-outline" @click="restart">回到首页</button>
      </div>
    </div>
    <p v-if="errorMsg" class="notice notice--danger">{{ errorMsg }}</p>
    <p class="aux">分析在本机浏览器内完成。请保持此标签页在前台；关闭页面或锁屏会中断，回到历史记录可继续（需要重新选择同一个文件）。</p>
  </div>
</template>
