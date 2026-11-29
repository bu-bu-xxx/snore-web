<script setup lang="ts">
import { onMounted, ref } from "vue";
import { startTusUpload } from "../api";
import { fmtBytes } from "../utils";

const emit = defineEmits<{
  (e: "uploaded", info: { uploadId: string; filename: string; size: number }): void;
  (e: "selected"): void;
  (e: "cancelled"): void;
}>();

const fileInput = ref<HTMLInputElement>();
const file = ref<File | null>(null);
const state = ref<"idle" | "uploading" | "paused" | "error" | "uploaded">("idle");
const pct = ref(0);
const uploaded = ref(0);
const total = ref(0);
const errorMsg = ref("");
const hasPending = ref(false);
let current: ReturnType<typeof startTusUpload> | null = null;

const resumeUrl = () => localStorage.getItem("snore_upload_url") || null;

onMounted(() => {
  hasPending.value = !!resumeUrl();
});

function pick() {
  fileInput.value?.click();
}

function onFile(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) setFile(f);
}

function onDrop(e: DragEvent) {
  const f = e.dataTransfer?.files?.[0];
  if (f) setFile(f);
}

function setFile(f: File) {
  file.value = f;
  errorMsg.value = "";
  state.value = "idle";
  // 重新选文件：通知首页清掉"已上传待分析"的旧记录
  emit("selected");
}

function start() {
  if (!file.value) return;
  const resume = resumeUrl();
  const info = { filename: file.value.name, size: file.value.size };
  state.value = "uploading";
  errorMsg.value = "";
  current = startTusUpload(
    file.value,
    resume,
    (p, up, t) => {
      pct.value = p;
      uploaded.value = up;
      total.value = t;
    },
    (id) => {
      // 上传完成只到"待分析"这一步，是否开始 snore 分析由用户点「开始分析」决定
      hasPending.value = false;
      pct.value = 100;
      state.value = "uploaded";
      emit("uploaded", { uploadId: id, ...info });
    },
    (msg) => {
      state.value = "error";
      errorMsg.value = msg;
    }
  );
}

function pause() {
  current?.upload.abort();
  state.value = "paused";
}

function resumeUpload() {
  if (!file.value) {
    errorMsg.value = "请先重新选择同一个录音文件再继续上传";
    return;
  }
  start();
}

function cancel() {
  current?.upload.abort();
  localStorage.removeItem("snore_upload_url");
  current = null;
  state.value = "idle";
  pct.value = 0;
  file.value = null;
  if (fileInput.value) fileInput.value.value = "";
  hasPending.value = false;
  emit("cancelled");
}

/** 供首页「放弃这份录音」调用：把上传组件恢复到初始状态（不动服务器上的上传记录） */
function reset() {
  current?.upload.abort();
  current = null;
  state.value = "idle";
  pct.value = 0;
  uploaded.value = 0;
  total.value = 0;
  errorMsg.value = "";
  file.value = null;
  if (fileInput.value) fileInput.value.value = "";
  hasPending.value = !!resumeUrl();
}

defineExpose({ reset });
</script>

<template>
  <div>
    <div v-if="hasPending && state === 'idle'" class="notice">
      有一次未完成的上传。重新选择同一个录音文件后点「继续上传」。
    </div>

    <div
      class="dropzone"
      :class="{ active: state === 'uploading' }"
      @click="pick"
      @dragover.prevent
      @drop.prevent="onDrop"
    >
      <input ref="fileInput" type="file" accept="audio/*" @change="onFile" />
      <p v-if="!file" style="margin: 0">选择录音文件（m4a/wav 最佳，mp3/aac/ogg 也可）</p>
      <p v-else style="margin: 0">
        {{ file.name }} · {{ fmtBytes(file.size) }}
      </p>
    </div>

    <div v-if="file && (state === 'uploading' || state === 'paused' || state === 'error')" style="margin-top: 12px">
      <div class="row-between">
        <span class="aux">{{ pct }}% · 已传 {{ fmtBytes(uploaded) }} / {{ fmtBytes(total) }}</span>
        <span style="display: flex; gap: 8px">
          <button v-if="state === 'uploading'" class="btn btn-outline" @click="pause">暂停</button>
          <button v-if="state === 'paused'" class="btn btn-outline" @click="resumeUpload">继续</button>
          <button v-if="state === 'error'" class="btn btn-outline" @click="resumeUpload">继续上传</button>
          <button v-if="state !== 'idle'" class="btn btn-text" @click="cancel">取消</button>
        </span>
      </div>
      <div class="progressbar" style="margin-top: 6px"><div :style="{ width: pct + '%' }"></div></div>
      <p v-if="errorMsg" class="notice notice--danger" style="margin-top: 8px">{{ errorMsg }}</p>
    </div>

    <div v-if="file && state === 'idle'" style="margin-top: 12px">
      <button class="btn btn-primary" style="width: 100%" @click="start">
        {{ resumeUrl() ? "继续上传" : "开始上传" }}
      </button>
    </div>
  </div>
</template>
