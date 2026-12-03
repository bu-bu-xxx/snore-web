<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { api } from "../api";
import { useAppStore } from "../store";
import { fmtBytes, fmtDate, fmtDurationHuman, fmtRatio } from "../utils";

const router = useRouter();
const store = useAppStore();

interface HistoryJob {
  id: string;
  status: string;
  filename: string;
  created_at: number;
  duration_sec: number | null;
  event_total_sec?: number;
  event_count?: number;
  integrity_count?: number;
  progress: number;
  error?: string | null;
  resumable?: boolean;
}

const jobs = ref<HistoryJob[]>([]);
const errorMsg = ref("");
const cleanup = ref<{ count: number; at: number } | null>(null);
const backupBusy = ref(false);
const backupMsg = ref("");
const importInput = ref<HTMLInputElement | null>(null);

onMounted(async () => {
  await store.loadConfig();
  await load();
});

async function load() {
  try {
    const h = await api.getHistory();
    jobs.value = h.jobs;
    cleanup.value = h.last_retention_cleanup ?? null;
    store.retentionDays = h.retention_days ?? 30;
    store.diskUsedBytes = h.disk_used_bytes ?? 0;
    store.quotaBytes = h.quota_bytes ?? 0;
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : "无法读取历史记录";
  }
}

const STATUS: Record<string, string> = {
  queued: "排队中",
  analyzing: "分析中",
  done: "已完成",
  failed: "失败",
  canceled: "已取消",
  paused: "已中断（可继续）",
};

function statusLabel(j: HistoryJob): string {
  if (j.status === "failed") return j.resumable ? "失败（可继续）" : "失败";
  return STATUS[j.status] ?? j.status;
}

function open(j: HistoryJob) {
  if (j.status === "done") router.push(`/jobs/${j.id}/report`);
  else router.push(`/jobs/${j.id}`);
}

async function del(j: HistoryJob) {
  if (!confirm("将删除这次记录的报告、统计和全部录音片段，无法恢复。确定删除？")) return;
  await api.deleteJob(j.id);
  await load();
}

function ratio(j: HistoryJob): string {
  if (!j.duration_sec || !j.event_total_sec) return "—";
  return fmtRatio(j.event_total_sec / j.duration_sec);
}

async function exportBackup() {
  backupBusy.value = true;
  backupMsg.value = "";
  try {
    await api.exportBackup();
    backupMsg.value = "备份已开始下载（含报告与事件；不含音频片段）。";
  } catch (e) {
    backupMsg.value = e instanceof Error ? e.message : "导出失败";
  } finally {
    backupBusy.value = false;
  }
}

function pickImport() {
  backupMsg.value = "";
  importInput.value?.click();
}

async function onImportFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = "";
  if (!f) return;
  backupBusy.value = true;
  backupMsg.value = "";
  try {
    const r = await api.importBackup(f);
    backupMsg.value = `已导入 ${r.imported} 条报告。导入的记录不含音频片段，无法回听。`;
    await load();
  } catch (e) {
    backupMsg.value = e instanceof Error ? e.message : "导入失败";
  } finally {
    backupBusy.value = false;
  }
}

function usagePct(): number {
  if (!store.quotaBytes) return 0;
  return Math.min(100, Math.round((store.diskUsedBytes / store.quotaBytes) * 100));
}
</script>

<template>
  <div class="page">
    <div class="row-between">
      <h1>历史记录</h1>
      <div class="row">
        <button class="btn btn-outline" :disabled="backupBusy" @click="exportBackup">导出备份</button>
        <button class="btn btn-outline" :disabled="backupBusy" @click="pickImport">导入备份</button>
        <input ref="importInput" type="file" accept="application/json,.json" style="display: none" @change="onImportFile" />
      </div>
    </div>
    <p class="aux">
      本机已用 {{ fmtBytes(store.diskUsedBytes) }}<template v-if="store.quotaBytes"> / 可用配额约 {{ fmtBytes(store.quotaBytes) }}（{{ usagePct() }}%）</template>
      · 记录保留 {{ store.retentionDays === 0 ? "永久" : store.retentionDays + " 天" }}
    </p>

    <p v-if="errorMsg" class="notice notice--danger">{{ errorMsg }}</p>
    <p v-if="backupMsg" class="notice">{{ backupMsg }}</p>
    <p v-if="store.quotaBytes && usagePct() >= 90" class="notice notice--danger">
      浏览器存储空间接近上限，建议删除旧记录或先导出备份，否则新的长录音可能无法分析。
    </p>

    <div v-if="cleanup" class="notice">已按保留策略删除 {{ cleanup.count }} 条旧记录。</div>

    <div v-if="jobs.length === 0" class="card" style="text-align: center">
      还没有记录，去首页上传第一段录音。
    </div>

    <div v-for="j in jobs" :key="j.id" class="card" style="margin: 8px 0; cursor: pointer" @click="open(j)">
      <div class="row-between">
        <b>{{ fmtDate(j.created_at) }}</b>
        <span :style="{ color: j.status === 'failed' ? 'var(--danger)' : 'var(--text-secondary)' }">
          {{ statusLabel(j) }}
          <span v-if="j.status === 'analyzing'" class="aux">（{{ Math.round(j.progress) }}%）</span>
        </span>
      </div>
      <p class="aux" style="margin: 4px 0 0">
        {{ j.filename }}
      </p>
      <div class="row" style="flex-wrap: wrap; margin-top: 6px">
        <span class="aux">有效时长 {{ j.duration_sec ? fmtDurationHuman(j.duration_sec) : "—" }}</span>
        <span class="aux">疑似 {{ j.event_total_sec != null ? fmtDurationHuman(j.event_total_sec) : "—" }}</span>
        <span class="aux">占比 {{ ratio(j) }}</span>
        <span v-if="j.integrity_count" class="aux" style="color: var(--warn)">异常提示 {{ j.integrity_count }} 条</span>
      </div>
      <div class="row" style="margin-top: 6px" @click.stop>
        <button class="btn btn-text" @click="open(j)">{{ j.status === "done" ? "查看" : "继续/查看" }}</button>
        <button class="btn btn-text" style="color: var(--danger)" @click="del(j)">删除</button>
      </div>
    </div>
  </div>
</template>
