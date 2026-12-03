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
const guideEl = ref<HTMLDetailsElement | null>(null);
const sleepTime = ref("");
const busy = ref(false);
const errorMsg = ref("");
const paramsPanel = ref<InstanceType<typeof ParamsPanel>>();
const uploader = ref<InstanceType<typeof Uploader>>();
const selectedFile = ref<File | null>(null);
const selectedInfo = ref<{ filename: string; size: number } | null>(null);

const durationHint = computed(() => {
  const lo = Number(store.config["min_duration_min"]?.value ?? 10);
  const hi = Number(store.config["max_duration_min"]?.value ?? 840);
  return lo > 0 ? `${fmtMinutes(lo)}–${fmtMinutes(hi)}` : `最长 ${fmtMinutes(hi)}`;
});

const guide = computed(() => [
  "用什么录：手机自带录音机；m4a/wav 最佳，mp3/aac/ogg/flac/webm 也可。",
  "放在哪：床头 0.5–1.5 米，麦克风朝上，避开被褥摩擦与空调直吹。",
  "怎么设置：飞行模式、插电、关省电限制、勿扰。",
  `录多久：整夜一次录完；单文件 ${durationHint.value}（以本机配置为准）。`,
]);

onMounted(() => {
  if (guideEl.value) guideEl.value.open = localStorage.getItem("snore_guide") !== "0";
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

function onSelected(file: File, info: { filename: string; size: number }) {
  selectedFile.value = file;
  selectedInfo.value = info;
  errorMsg.value = "";
}

function onCleared() {
  selectedFile.value = null;
  selectedInfo.value = null;
}

async function startAnalysis() {
  const f = selectedFile.value;
  if (!f) {
    errorMsg.value = "请先选择录音文件";
    return;
  }
  busy.value = true;
  errorMsg.value = "";
  try {
    const params = (paramsPanel.value as unknown as { getParams(): Record<string, unknown> })?.getParams() ?? {};
    if (sleepTime.value) params.sleep_time = sleepTime.value;
    const res = await api.createJob(f, params);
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

    <Uploader ref="uploader" @selected="onSelected" @cleared="onCleared" />

    <ParamsPanel ref="paramsPanel" />

    <div class="row-between" style="margin-top: 12px">
      <span>入睡时间（可选，用于时间轴钟点）</span>
      <input type="time" v-model="sleepTime" style="width: 130px" />
    </div>
    <p class="aux">只用于把时间轴标成钟点；不填则显示"第 1 小时"。</p>

    <div v-if="selectedInfo" class="card" style="margin-top: 12px">
      <p class="aux" style="margin: 0 0 10px">
        已选择：{{ selectedInfo.filename }}（{{ fmtBytes(selectedInfo.size) }}）
      </p>
      <button class="btn btn-primary" style="width: 100%" :disabled="busy" @click="startAnalysis">
        {{ busy ? "正在开始分析…" : "开始分析" }}
      </button>
      <p class="aux" style="margin: 8px 0 0; text-align: center">
        分析在本机浏览器内完成，文件不会上传。分析期间请保持此标签页在前台。
      </p>
      <button class="btn btn-text" style="width: 100%" :disabled="busy" @click="uploader?.reset()">放弃这份录音</button>
    </div>

    <p v-if="errorMsg" class="notice notice--danger">{{ errorMsg }}</p>
    <p class="aux" style="text-align: center">
      约 10–30 分钟拿到报告（14 小时录音）；分析期间请勿关闭页面或锁屏。
    </p>
  </div>
</template>
