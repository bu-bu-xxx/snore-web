<script setup lang="ts">
import { ref } from "vue";
import { fmtBytes } from "../utils";

const emit = defineEmits<{
  (e: "selected", file: File, info: { filename: string; size: number }): void;
  (e: "cleared"): void;
}>();

const fileInput = ref<HTMLInputElement>();
const file = ref<File | null>(null);

function pick() {
  fileInput.value?.click();
}

function setFile(f: File) {
  file.value = f;
  emit("selected", f, { filename: f.name, size: f.size });
}

function onFile(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) setFile(f);
}

function onDrop(e: DragEvent) {
  const f = e.dataTransfer?.files?.[0];
  if (f) setFile(f);
}

function reset() {
  file.value = null;
  if (fileInput.value) fileInput.value.value = "";
  emit("cleared");
}

function clear() {
  reset();
}

defineExpose({ reset });
</script>

<template>
  <div>
    <div class="dropzone" @click="pick" @dragover.prevent @drop.prevent="onDrop">
      <input
        ref="fileInput"
        type="file"
        accept="audio/*,.m4a,.wav,.mp3,.aac,.ogg,.flac,.webm,.opus"
        @change="onFile"
      />
      <p v-if="!file" style="margin: 0">选择录音文件（m4a/wav 最佳；mp3/aac/ogg/flac/webm 也可）</p>
      <p v-else style="margin: 0">{{ file.name }} · {{ fmtBytes(file.size) }}</p>
    </div>

    <div v-if="file" class="row" style="margin-top: 12px">
      <button class="btn btn-text" @click="clear">重新选择</button>
      <span class="aux" style="margin-left: auto">文件不会上传，只在本机分析</span>
    </div>
  </div>
</template>
