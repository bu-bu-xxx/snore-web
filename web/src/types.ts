export interface ConfigItem {
  value: string | number | boolean;
  locked: boolean;
}

export interface JobInfo {
  id: string;
  status: "queued" | "analyzing" | "done" | "failed" | "canceled" | "deleted" | "paused";
  stage: number;
  progress: number;
  filename: string;
  size_bytes: number;
  duration_sec: number | null;
  created_at: number;
  error: string | null;
  /** 是否允许“重新选择同一文件继续”。 */
  resumable?: boolean;
  /** 是否因刷新/关闭页面而中断（而不是普通失败）。 */
  interrupted?: boolean;
}

export interface EventItem {
  id: number;
  seq: number;
  start_sec: number;
  end_sec: number;
  peak_score: number;
  review: "是" | "不是" | "不确定" | null;
  clip_id: number | null;
  clip_missing?: number;
  /** 该事件所属片段在整晚录音里的起止（重算后片段可能保留旧范围） */
  clip_start_sec?: number | null;
  clip_end_sec?: number | null;
}

export interface ParamsValue {
  value: string | number | boolean;
  flag: "default" | "user" | "clamped";
  locked: boolean;
}

export interface ReportData {
  job_id: string;
  engine: string;
  tier: string;
  params: Record<string, ParamsValue>;
  duration_sec: number;
  windows: number;
  cards: {
    valid_duration_sec: number;
    total_event_sec: number;
    event_ratio: number;
    event_count: number;
    saved_clip_sec: number;
    save_limited: boolean;
  };
  distribution_30min: number[];
  distribution_counts_30min?: number[];
  /** 每根柱代表的录音时长（秒）；旧报告没有该字段时前端按 时长/柱数 推算 */
  distribution_bucket_sec?: number;
  /** 原始录音是否还在（决定重算能否重新切片段） */
  original_available?: boolean;
  integrity: { id: number; code: string; detail: string }[];
  recalc?: {
    note: string;
    prev: { tier: string; event_count: number; total_event_sec: number };
    now: { tier: string; event_count: number; total_event_sec: number };
  };
  created_at: number;
}
