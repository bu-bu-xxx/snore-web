import { defineStore } from "pinia";
import { api, isAuthError } from "./api";
import type { ConfigItem } from "./types";

export const useAppStore = defineStore("app", {
  state: () => ({
    config: {} as Record<string, ConfigItem>,
    retentionDays: 30,
    diskUsedBytes: 0,
    authNeeded: false,
    authError: "",
    authBusy: false,
  }),
  actions: {
    async loadConfig() {
      try {
        this.config = await api.getConfig();
        this.authNeeded = false;
        const h = await api.getHistory();
        this.retentionDays = h.retention_days ?? 30;
        this.diskUsedBytes = h.disk_used_bytes ?? 0;
      } catch (e) {
        if (isAuthError(e)) this.authNeeded = true;
        else throw e;
      }
    },
    async login(password: string) {
      this.authBusy = true;
      this.authError = "";
      try {
        await api.auth(password);
        await this.loadConfig();
      } catch (e) {
        this.authError = e instanceof Error ? e.message : "登录失败";
      } finally {
        this.authBusy = false;
      }
    },
  },
});
