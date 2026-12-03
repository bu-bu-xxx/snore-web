/** 浏览器本地配置：替代原 L1 deployer.conf 中“使用者能感知”的部分。 */

export interface ConfigItem {
  value: string | number | boolean;
  locked: boolean;
}

export interface LocalParams {
  sensitivity: "low" | "standard" | "high";
  clip_save_limit_min: number;
  clip_padding_sec: number;
  clip_merge_gap_sec: number;
  keep_original: boolean;
  sleep_time?: string | null;
}

export const DEFAULT_CONFIG: Record<string, string | number | boolean> = {
  sensitivity: "standard",
  clip_save_limit_min: 0,
  clip_padding_sec: 1,
  clip_merge_gap_sec: 1,
  keep_original: false,
  retention_days: 30,
  remember_last: true,
  max_file_mb: 2048,
  min_duration_min: 10,
  max_duration_min: 840,
  allowed_formats: "m4a,wav,mp3,aac,ogg,flac,webm",
  allow_export: true,
  allow_review: true,
  allow_recalc: true,
  access_password: "",
  dark_mode: "auto",
};

export function loadLocalConfig(): Record<string, ConfigItem> {
  const out: Record<string, ConfigItem> = {};
  for (const [k, v] of Object.entries(DEFAULT_CONFIG)) out[k] = { value: v, locked: false };
  return out;
}

export function clampParams(requested: Partial<LocalParams> | undefined, cfg = DEFAULT_CONFIG): LocalParams {
  const tier = String(requested?.sensitivity ?? cfg.sensitivity);
  const sensitivity = (["low", "standard", "high"].includes(tier) ? tier : cfg.sensitivity) as LocalParams["sensitivity"];
  const clipSave = Math.max(0, Math.floor(Number(requested?.clip_save_limit_min ?? cfg.clip_save_limit_min) || 0));
  const clampPad = (v: unknown, fallback: number) => Math.max(0, Math.min(5, Number(v ?? fallback) || 0));
  return {
    sensitivity,
    clip_save_limit_min: clipSave,
    clip_padding_sec: clampPad(requested?.clip_padding_sec, Number(cfg.clip_padding_sec)),
    clip_merge_gap_sec: clampPad(requested?.clip_merge_gap_sec, Number(cfg.clip_merge_gap_sec)),
    keep_original: Boolean(requested?.keep_original ?? cfg.keep_original),
    sleep_time: requested?.sleep_time || null,
  };
}

export function paramsSnapshot(p: LocalParams): Record<string, { value: unknown; flag: string; locked: boolean }> {
  return {
    sensitivity: { value: p.sensitivity, flag: "user", locked: false },
    clip_save_limit_min: { value: p.clip_save_limit_min, flag: "user", locked: false },
    clip_padding_sec: { value: p.clip_padding_sec, flag: "user", locked: false },
    clip_merge_gap_sec: { value: p.clip_merge_gap_sec, flag: "user", locked: false },
    keep_original: { value: p.keep_original, flag: "user", locked: false },
    sleep_time: { value: p.sleep_time ?? null, flag: p.sleep_time ? "user" : "default", locked: false },
  };
}
