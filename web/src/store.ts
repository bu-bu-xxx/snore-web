import { defineStore } from "pinia";
import { api } from "./api";
import type { ConfigItem } from "./types";

export const useAppStore = defineStore("app", {
  state: () => ({
    config: {} as Record<string, ConfigItem>,
    retentionDays: 30,
    diskUsedBytes: 0,
    quotaBytes: 0,
    authNeeded: false,
    authError: "",
    authBusy: false,
  }),
  actions: {
    async loadConfig() {
      this.config = await api.getConfig();
      this.authNeeded = false;
      const h = await api.getHistory();
      this.retentionDays = h.retention_days ?? 30;
      this.diskUsedBytes = h.disk_used_bytes ?? 0;
      this.quotaBytes = h.quota_bytes ?? 0;
    },
    async login(_password: string) {
      // 纯浏览器版本没有服务端口令。
      await this.loadConfig();
    },
  },
});
