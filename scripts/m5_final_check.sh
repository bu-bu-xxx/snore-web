#!/usr/bin/env bash
# 最终验收审计（在服务器执行）：页面托管 + 完整闭环 + 关键产物 + 导出
set -euo pipefail
PY=/root/miniconda3/envs/snore/bin/python
BASE=http://127.0.0.1:8000
ROOT=/root/autodl-tmp/snore-web
SRC=$ROOT/data/synthetic_1h_seed42.wav
SIZE=$(stat -c%s "$SRC")
B64=$(echo -n final.wav | base64 -w0)

echo "=== A. 服务与页面 ==="
curl -s "$BASE/api/health"; echo
for p in / /history /about /jobs/abc/report; do
  printf "%-18s " "$p"; curl -s -o /dev/null -w "%{http_code} %{content_type}\n" "$BASE$p"
done

echo "=== B. 完整闭环（上传→分析→报告） ==="
RESP=$(curl -s -i -X POST -H "Upload-Length: $SIZE" -H "Upload-Metadata: filename $B64" "$BASE/files/")
ID=$(echo "$RESP" | tr -d '\r' | grep -i '^location:' | awk '{print $2}' | sed 's|.*/||')
curl -s -X PATCH -H "Content-Type: application/offset+octet-stream" -H "Upload-Offset: 0" --data-binary @"$SRC" "$BASE/files/$ID" -o /dev/null -w "upload: %{http_code}\n"
JOB=$(curl -s -X POST -H "Content-Type: application/json" -d "{\"upload_id\": \"$ID\", \"params\": {\"sleep_time\": \"23:00\"}}" "$BASE/api/jobs")
JOBID=$(echo "$JOB" | $PY -c 'import json,sys; print(json.load(sys.stdin)["job_id"])')
echo "job_id=$JOBID"
for i in $(seq 1 90); do
  ST=$(curl -s "$BASE/api/jobs/$JOBID" | $PY -c 'import json,sys; print(json.load(sys.stdin)["status"])')
  echo "poll $i: $ST"
  [ "$ST" = "done" ] && break
  sleep 5
done

echo "=== C. 报告关键字段 ==="
curl -s "$BASE/api/jobs/$JOBID/report" | $PY -c 'import json,sys; d=json.load(sys.stdin); print(json.dumps({"tier": d["tier"], "engine": d["engine"], "cards": d["cards"], "dist_buckets": len(d["distribution_30min"]), "dist_counts_sum": sum(d.get("distribution_counts_30min", [])), "sleep_time": d["params"].get("sleep_time")}, ensure_ascii=False, indent=1))'

echo "=== D. 作业目录产物 ==="
ls -la "$ROOT/data/jobs/$JOBID" | awk '{print $5, $9}' | tail -n +2
echo "clips: $(ls "$ROOT/data/jobs/$JOBID/clips" 2>/dev/null | wc -l) 个"
echo "windows.jsonl 行数: $(wc -l < "$ROOT/data/jobs/$JOBID/windows.jsonl")"

echo "=== E. 复核 + 片段 + CSV 导出 ==="
E1=$(curl -s "$BASE/api/jobs/$JOBID/events?limit=1" | $PY -c 'import json,sys; print(json.load(sys.stdin)["events"][0]["id"])')
curl -s -X PUT -H "Content-Type: application/json" -d '{"review": "是"}' "$BASE/api/jobs/$JOBID/events/$E1/review"; echo
curl -s "$BASE/api/jobs/$JOBID/events?limit=1" | $PY -c 'import json,sys; print("review:", json.load(sys.stdin)["events"][0]["review"])'
CLIP=$(curl -s "$BASE/api/jobs/$JOBID/events?limit=20" | $PY -c 'import json,sys; es=json.load(sys.stdin)["events"]; print(next((e["clip_id"] for e in es if e["clip_id"]), 0))')
curl -s -o /dev/null -w "clip: %{http_code} %{size_download} bytes\n" "$BASE/api/jobs/$JOBID/clips/$CLIP"
curl -s "$BASE/api/jobs/$JOBID/export.csv" | head -2

echo "=== F. 历史（含聚合字段） ==="
curl -s "$BASE/api/history" | $PY -c 'import json,sys; d=json.load(sys.stdin); j=[x for x in d["jobs"] if x["id"]=="'$JOBID'"][0]; print(json.dumps({"retention_days": d["retention_days"], "disk_used_bytes": d["disk_used_bytes"], "job": {"status": j["status"], "event_count": j["event_count"], "event_total_sec": j["event_total_sec"], "integrity_count": j["integrity_count"]}}, ensure_ascii=False, indent=1))'

echo "=== ALL CHECKS DONE ==="
