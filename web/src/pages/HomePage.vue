<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { api } from "../api";
import { useAppStore } from "../store";
import { fmtBytes, fmtMinutes } from "../utils";
import Uploader from "../components/Uploader.vue";
import ParamsPanel from "../components/ParamsPanel.vue";

const router = useRouter();
const store = useAppStore();
// 录音指引用 <details> 原生折叠：只读它自身的 open 状态，不用响应式 :open 绑定，
// 否则“Vue 改 open → details 派发 toggle → 又改状态 → 再改 open”会来回抖动。
const guideEl = ref<HTMLDetailsElement | null>(null);
const sleepTime = ref("");
const busy = ref(false);
const errorMsg = ref("");
const paramsPanel = ref<InstanceType<typeof ParamsPanel>>();
const uploader = ref<InstanceType<typeof Uploader>>();

interface PendingUpload {
  uploadId: string;
  filename: string;
  size: number;
}

const PENDING_KEY = "snore_pending_upload";
const pendingUpload = ref<PendingUpload | null>(readPending());

function readPending(): PendingUpload | null {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as PendingUpload;
    return p && p.uploadId ? p : null;
  } catch {
    return null;
  }
}

function savePending(p: PendingUpload | null) {
  pendingUpload.value = p;
  if (p) localStorage.setItem(PENDING_KEY, JSON.stringify(p));
  else localStorage.removeItem(PENDING_KEY);
}

// 时长上下限来自部署者配置（config/deployer.conf：min_duration_min / max_duration_min，单位分钟）
const durationHint = computed(() => {
  const lo = Number(store.config["min_duration_min"]?.value ?? 10);
  const hi = Number(store.config["max_duration_min"]?.value ?? 840);
  return lo > 0 ? `${fmtMinutes(lo)}–${fmtMinutes(hi)}` : `最长 ${fmtMinutes(hi)}`;
});

const guide = computed(() => [
  "用什么录：手机自带录音机；m4a/wav 最佳，mp3/aac/ogg 也可。",
  "放在哪：床头 0.5–1.5 米，麦克风朝上，避开被褥摩擦与空调直吹。",
  "怎么设置：飞行模式、插电、关省电限制、勿扰。",
  `录多久：整夜一次录完；单文件 ${durationHint.value}（以部署者配置为准）。`,
]);

onMounted(() => {
  if (guideEl.value) guideEl.value.open = localStorage.getItem("snore_guide") !== "0";
  // 首页也要拿到配置，才能显示实际生效的时长上下限（说明页同样会加载）。
  if (!Object.keys(store.config).length) void store.loadConfig().catch(() => {});
});

function onGuideToggle() {
  if (guideEl.value) localStorage.setItem("snore_guide", guideEl.value.open ? "1" : "0");
}

async function copyGuide() {
  try {
    await navigator.clipboard.writeText(guide.value.join("\n"));
  } catch {
    /* ignore */
  }
}

async function onUploaded(info: PendingUpload) {
  // 上传完成不等于开始分析：先把上传结果记下来，等用户点「开始分析」
  busy.value = false;
  errorMsg.value = "";
  savePending(info);
}

function onFileSelected() {
  // 重新选了文件：旧的"已上传待分析"不再适用（记录仍在服务器上，会按上传清理策略回收）
  if (pendingUpload.value) savePending(null);
  errorMsg.value = "";
}

function onUploadCancelled() {
  savePending(null);
}

function abandonPending() {
  if (busy.value) return;
  savePending(null);
  uploader.value?.reset();
}

async function startAnalysis() {
  const pending = pendingUpload.value;
  if (!pending) {
    errorMsg.value = "请先选择录音文件并上传完成";
    return;
  }
  busy.value = true;
  errorMsg.value = "";
  try {
    const params = (paramsPanel.value as unknown as { getParams(): Record<string, unknown> })?.getParams() ?? {};
    if (sleepTime.value) params.sleep_time = sleepTime.value;
    const res = await api.createJob(pending.uploadId, params);
    savePending(null);
    router.push(`/jobs/${res.job_id}`);
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : "创建分析任务失败";
    busy.value = false;
  }
}
</script>

<template>
  <div class="page">
    <h1>录音准备好了吗</h1>

    <details class="card" ref="guideEl" @toggle="onGuideToggle">
      <summary>录音指引</summary>
      <ol style="margin: 8px 0; padding-left: 20px">
        <li v-for="g in guide" :key="g">{{ g }}</li>
      </ol>
      <button class="btn btn-outline" @click="copyGuide">复制清单</button>
    </details>

    <Uploader ref="uploader" @uploaded="onUploaded" @selected="onFileSelected" @cancelled="onUploadCancelled" />

    <ParamsPanel ref="paramsPanel" />

    <div class="row-between" style="margin-top: 12px">
      <span>入睡时间（可选，用于时间轴钟点）</span>
      <input type="time" v-model="sleepTime" style="width: 130px" />
    </div>
    <p class="aux">只用于把时间轴标成钟点；不填则显示"第 1 小时"。</p>

    <div v-if="pendingUpload" class="card" style="margin-top: 12px">
      <p class="aux" style="margin: 0 0 10px">
        已上传完成：{{ pendingUpload.filename }}（{{ fmtBytes(pendingUpload.size) }}）
      </p>
      <button class="btn btn-primary" style="width: 100%" :disabled="busy" @click="startAnalysis">
        {{ busy ? "正在创建分析任务…" : "开始分析" }}
      </button>
      <p class="aux" style="margin: 8px 0 0; text-align: center">
        点击「开始分析」后才会开始识别；分析期间可以离开页面，回来仍能看到进度。
      </p>
      <button class="btn btn-text" style="width: 100%" :disabled="busy" @click="abandonPending">放弃这份录音</button>
    </div>

    <p v-if="errorMsg" class="notice notice--danger">{{ errorMsg }}</p>
    <p class="aux" style="text-align: center">
      选择文件并上传后点「开始分析」开始识别，约 10–20 分钟拿到报告。分析期间可以离开页面，回来仍能看到进度。
    </p>
  </div>
</template>
