<script setup lang="ts">
import { onMounted } from "vue";
import { useAppStore } from "./store";

const store = useAppStore();
onMounted(() => {
  if (!Object.keys(store.config).length) void store.loadConfig().catch(() => {});
});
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

  <router-view />
</template>
