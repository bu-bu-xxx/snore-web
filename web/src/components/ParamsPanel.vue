<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useAppStore } from "../store";

const store = useAppStore();
const expanded = ref(false);

const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem("snore_params") || "{}");
  } catch {
    return {};
  }
})();

const model = ref({
  sensitivity: (saved.sensitivity as string) || "standard",
  clip_save_limit_min: (saved.clip_save_limit_min as number) ?? 0,
  clip_padding_sec: (saved.clip_padding_sec as number) ?? 1,
  clip_merge_gap_sec: (saved.clip_merge_gap_sec as number) ?? 1,
  keep_original: (saved.keep_original as boolean) ?? false,
});

const cfg = (k: string) => store.config[k];
const locked = (k: string) => !!cfg(k)?.locked;
const cval = (k: string) => cfg(k)?.value;

// 部署者默认值：没有"记住的上次选择"时用它预填；被 locked 的项一律用部署者值。
watch(
  () => Object.keys(store.config).length,
  () => {
    if (!cval("sensitivity")) return; // 配置还没加载
    const hasSaved = (k: string) => saved[k] !== undefined;
    if (locked("sensitivity") || !hasSaved("sensitivity")) model.value.sensitivity = String(cval("sensitivity") ?? model.value.sensitivity);
    if (locked("clip_save_limit_min") || !hasSaved("clip_save_limit_min")) model.value.clip_save_limit_min = Number(cval("clip_save_limit_min") ?? model.value.clip_save_limit_min);
    if (locked("clip_padding_sec") || !hasSaved("clip_padding_sec")) model.value.clip_padding_sec = Number(cval("clip_padding_sec") ?? model.value.clip_padding_sec);
    if (locked("clip_merge_gap_sec") || !hasSaved("clip_merge_gap_sec")) model.value.clip_merge_gap_sec = Number(cval("clip_merge_gap_sec") ?? model.value.clip_merge_gap_sec);
    if (locked("keep_original") || !hasSaved("keep_original")) model.value.keep_original = Boolean(cval("keep_original") ?? model.value.keep_original);
  },
  { immediate: true }
);

watch(
  model,
  (v) => {
    if (cfg("remember_last")?.value !== false) {
      localStorage.setItem("snore_params", JSON.stringify(v));
    }
  },
  { deep: true }
);

const tierLabel: Record<string, string> = { low: "低", standard: "标准", high: "高" };
const limitLabel: Record<number, string> = { 0: "不限", 10: "10 分钟", 30: "30 分钟", 60: "60 分钟" };

const summary = computed(() => {
  const lim = model.value.clip_save_limit_min;
  return `${tierLabel[model.value.sensitivity]}档 · ${limitLabel[lim] ?? lim + " 分钟"}上限 · 留白 ${model.value.clip_padding_sec} 秒`;
});

defineExpose({
  getParams: () => ({
    sensitivity: model.value.sensitivity,
    clip_save_limit_min: model.value.clip_save_limit_min,
    clip_padding_sec: model.value.clip_padding_sec,
    clip_merge_gap_sec: model.value.clip_merge_gap_sec,
    keep_original: model.value.keep_original,
  }),
});
</script>

<template>
  <div class="card">
    <div class="row-between">
      <span>本次参数：<b>{{ summary }}</b></span>
      <button class="btn btn-text" @click="expanded = !expanded">{{ expanded ? "收起" : "修改" }}</button>
    </div>

    <template v-if="expanded">
      <h2>识别</h2>
      <div class="seg" v-if="!locked('sensitivity')">
        <button v-for="t in ['low', 'standard', 'high']" :key="t" :class="{ on: model.sensitivity === t }" @click="model.sensitivity = t">
          {{ tierLabel[t] }}
        </button>
      </div>
      <p class="aux">越高越容易检出，也可能把更多杂音算成疑似。</p>

      <h2>录音片段</h2>
      <p v-if="locked('clip_save_limit_min')" class="aux">保存上限由部署者固定。</p>
      <div v-else class="row">
        <select v-model.number="model.clip_save_limit_min">
          <option :value="0">不限</option>
          <option :value="10">10 分钟</option>
          <option :value="30">30 分钟</option>
          <option :value="60">60 分钟</option>
        </select>
      </div>
      <p class="aux">上限只影响能回听多少，不影响识别统计。</p>

      <div class="row-between">
        <span>片段前后留白（各 {{ model.clip_padding_sec }} 秒）</span>
        <input
          :disabled="locked('clip_padding_sec')"
          type="number"
          min="0"
          max="5"
          step="0.5"
          style="width: 90px"
          v-model.number="model.clip_padding_sec"
        />
      </div>
      <div class="row-between" style="margin-top: 8px">
        <span>片段合并间隔（{{ model.clip_merge_gap_sec }} 秒）</span>
        <input
          :disabled="locked('clip_merge_gap_sec')"
          type="number"
          min="0"
          max="5"
          step="0.5"
          style="width: 90px"
          v-model.number="model.clip_merge_gap_sec"
        />
      </div>

      <h2>数据</h2>
      <label class="row">
        <input :disabled="locked('keep_original')" type="checkbox" v-model="model.keep_original" />
        <span>保留原始录音（分析完成后默认删除）</span>
      </label>

      <p v-if="cfg('remember_last')?.value === false" class="aux">部署者未启用"记住上次选择"，本次选择仅对这一次分析生效。</p>
    </template>
  </div>
</template>
