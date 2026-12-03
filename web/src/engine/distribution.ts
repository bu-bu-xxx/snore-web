/** 分布图分桶：整夜目标 30 分钟一桶，短录音按总时长等比缩小（4–48 桶）。 */

export const DIST_TARGET_BUCKET_SEC = 1800;
export const DIST_MIN_BUCKETS = 4;
export const DIST_MAX_BUCKETS = 48;

export function distributionPlan(durationSec: number): { count: number; span: number } {
  const duration = Math.max(Number(durationSec) || 0, 1);
  let count = Math.ceil(duration / DIST_TARGET_BUCKET_SEC);
  count = Math.max(DIST_MIN_BUCKETS, Math.min(DIST_MAX_BUCKETS, count));
  return { count, span: duration / count };
}

export function fillDistribution(
  events: Array<{ start_sec: number; end_sec: number }>,
  durationSec: number
): { buckets: number[]; counts: number[]; span: number } {
  const { count, span } = distributionPlan(durationSec);
  const buckets = new Array<number>(count).fill(0);
  const counts = new Array<number>(count).fill(0);
  for (const e of events) {
    const start = Number(e.start_sec);
    const end = Number(e.end_sec);
    let b = Math.floor(start / span);
    b = Math.max(0, Math.min(count - 1, b));
    buckets[b] += end - start;
    counts[b] += 1;
  }
  return { buckets, counts, span };
}
