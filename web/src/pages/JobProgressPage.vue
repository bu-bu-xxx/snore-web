<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api, subscribeProgress } from "../api";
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
let closeSse: (() => void) | null = null;
let timer: number | undefined;

async function load() {
  try {
    job.value = await api.getJob(jobId);
    handle(job.value);
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : "无法读取任务状态";
  }
}

function handle(j: JobInfo) {
  if (j.duration_sec) {
    total.value = j.duration_sec;
    analyzed.value = (j.duration_sec * j.progress) / 100;
  }
  if (j.status === "done") router.replace(`/jobs/${jobId}/report`);
}

onMounted(async () => {
  await load();
  closeSse = subscribeProgress(jobId, (d) => {
    if (d.status === "done") {
      router.replace(`/jobs/${jobId}/report`);
      return;
    }
    job.value = { ...(job.value as JobInfo), status: d.status as JobInfo["status"], stage: d.stage as number, progress: d.progress as number, error: (d.error as string) ?? null };
    handle(job.value);
  });
  timer = window.setInterval(load, 5000);
});

onBeforeUnmount(() => {
  closeSse?.();
  if (timer) window.clearInterval(timer);
});

async function cancel() {
  if (!confirm("取消后这次分析作废，需要重新上传。确定取消？")) return;
  await api.cancelJob(jobId);
  await load();
}

async function retry() {
  await api.retryJob(jobId);
  await load();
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
      <p v-if="job.status === 'queued'" class="aux">排队中，前面的任务完成后自动开始。</p>
      <p v-if="job.error" class="notice notice--danger">{{ job.error }}</p>
      <div class="row" style="margin-top: 12px">
        <button v-if="job.status === 'analyzing' || job.status === 'queued'" class="btn btn-outline" @click="cancel">取消</button>
        <button v-if="job.status === 'failed'" class="btn btn-primary" @click="retry">重试</button>
        <button v-if="job.status === 'canceled'" class="btn btn-outline" @click="router.push('/')">回到首页</button>
      </div>
    </div>
    <p v-if="errorMsg" class="notice notice--danger">{{ errorMsg }}</p>
    <p class="aux">进度只增不减。离开页面不影响分析，可从历史页回到这里。</p>
  </div>
</template>
