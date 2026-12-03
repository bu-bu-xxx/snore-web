import { createRouter, createWebHashHistory } from "vue-router";

const router = createRouter({
  // GitHub Pages 子路径无法为 /jobs/xxx 做 SPA 回退；hash 路由零配置。
  history: createWebHashHistory(),
  routes: [
    { path: "/", name: "home", component: () => import("./pages/HomePage.vue") },
    { path: "/jobs/:id", name: "progress", component: () => import("./pages/JobProgressPage.vue") },
    { path: "/jobs/:id/report", name: "report", component: () => import("./pages/ReportPage.vue") },
    { path: "/history", name: "history", component: () => import("./pages/HistoryPage.vue") },
    { path: "/about", name: "about", component: () => import("./pages/AboutPage.vue") },
    { path: "/:pathMatch(.*)*", redirect: "/" },
  ],
});

export default router;
