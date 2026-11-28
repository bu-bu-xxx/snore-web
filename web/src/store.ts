import { defineStore } from "pinia";
import { api } from "./api";
import type { ConfigItem } from "./types";

export const useAppStore = defineStore("app", {
  state: () => ({
    config: {} as Record<string, ConfigItem>,
    retentionDays: 30,
    diskUsedBytes: 0,
  }),
  actions: {
    async loadConfig() {
      this.config = await api.getConfig();
      try {
        const h = await api.getHistory();
        this.retentionDays = h.retention_days ?? 30;
        this.diskUsedBytes = h.disk_used_bytes ?? 0;
      } catch {
        /* ignore */
      }
    },
  },
});
