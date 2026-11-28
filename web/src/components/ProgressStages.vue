<script setup lang="ts">
defineProps<{ stage: number }>();
const stages = ["准备音频", "识别声音", "整理片段", "生成报告"];
</script>

<template>
  <div class="row" style="flex-wrap: wrap">
    <template v-for="(s, i) in stages" :key="s">
      <span :style="{ color: i + 1 === stage ? 'var(--primary)' : i + 1 < stage ? 'var(--text)' : 'var(--text-secondary)', fontWeight: i + 1 === stage ? 600 : 400 }">
        {{ i + 1 }}. {{ s }}
      </span>
      <span v-if="i < stages.length - 1" style="color: var(--line)">→</span>
    </template>
  </div>
</template>
