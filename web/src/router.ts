import { createRouter, createWebHistory } from "vue-router";

const router = createRouter({
  history: createWebHistory(),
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
