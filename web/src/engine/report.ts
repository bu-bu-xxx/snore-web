import type { ReportData } from "../types";
import { fillDistribution } from "./distribution";
import type { EngineEvent } from "./events";

export interface IntegrityFlag {
  code: string;
  detail: string;
}

export interface BuildReportArgs {
  jobId: string;
  engine: string;
  tier: string;
  params: Record<string, { value: unknown; flag: string; locked: boolean }>;
  durationSec: number;
  windows: number;
  events: EngineEvent[];
  integrity: IntegrityFlag[];
  savedClipSec: number;
  saveLimited: boolean;
  createdAt: number;
}

export function buildReport(a: BuildReportArgs): ReportData {
  const totalEventSec = a.events.reduce((s, e) => s + e.duration_sec, 0);
  const { buckets, counts, span } = fillDistribution(a.events, a.durationSec);
  return {
    job_id: a.jobId,
    engine: a.engine,
    tier: a.tier,
    params: a.params as ReportData["params"],
    duration_sec: round(a.durationSec, 3),
    windows: a.windows,
    cards: {
      valid_duration_sec: round(a.durationSec, 1),
      total_event_sec: round(totalEventSec, 1),
      event_ratio: a.durationSec > 0 ? round(totalEventSec / a.durationSec, 4) : 0,
      event_count: a.events.length,
      saved_clip_sec: round(a.savedClipSec, 1),
      save_limited: a.saveLimited,
    },
    distribution_30min: buckets.map((b) => round(b, 1)),
    distribution_counts_30min: counts,
    distribution_bucket_sec: round(span, 3),
    original_available: false,
    integrity: a.integrity.map((f, i) => ({ id: i + 1, code: f.code, detail: f.detail })),
    created_at: a.createdAt,
  };
}

function round(v: number, digits: number): number {
  const p = 10 ** digits;
  return Math.round((Number(v) + Number.EPSILON) * p) / p;
}
