<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useAppStore } from "./store";

const store = useAppStore();
const pw = ref("");

// 任何页面（尤其直接打开/刷新报告页）都需要配置（重算/导出开关），在应用启动时加载一次。
onMounted(() => {
  if (!Object.keys(store.config).length) void store.loadConfig().catch(() => {});
});

async function submit() {
  await store.login(pw.value);
  if (!store.authNeeded) pw.value = "";
}
</script>

<template>
  <header class="site">
    <div class="inner">
      <router-link to="/" class="brand">鼾声记录</router-link>
      <nav>
        <router-link to="/history">历史</router-link>
        <router-link to="/about">说明</router-link>
      </nav>
    </div>
  </header>

  <div v-if="store.authNeeded" class="page">
    <h1>需要口令</h1>
    <div class="card">
      <p class="aux">此站点启用了口令保护。口令由部署者设定。</p>
      <div class="row">
        <input type="password" v-model="pw" placeholder="请输入口令" style="flex: 1" @keyup.enter="submit" />
        <button class="btn btn-primary" :disabled="store.authBusy" @click="submit">
          {{ store.authBusy ? "验证中…" : "进入" }}
        </button>
      </div>
      <p v-if="store.authError" class="notice notice--danger">{{ store.authError }}</p>
      <p class="aux">忘记口令：由部署者在服务器配置中重置。</p>
    </div>
  </div>

  <router-view v-else />
</template>
