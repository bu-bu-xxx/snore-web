#!/usr/bin/env bash
# M2 API 测试二（服务器执行）：参数钳制快照、SSE、复核、片段 Range、取消、删除
set -euo pipefail
PY=/root/miniconda3/envs/snore/bin/python
BASE=http://127.0.0.1:8000
SRC=/root/autodl-tmp/snore-web/data/synthetic_1h_seed42.wav
SIZE=$(stat -c%s "$SRC")
B64=$(echo -n synthetic.wav | base64 -w0)

echo "=== 1) 上传 ==="
RESP=$(curl -s -i -X POST -H "Upload-Length: $SIZE" -H "Upload-Metadata: filename $B64" "$BASE/files/")
ID=$(echo "$RESP" | tr -d '\r' | grep -i '^location:' | awk '{print $2}' | sed 's|.*/||')
curl -s -X PATCH -H "Content-Type: application/offset+octet-stream" -H "Upload-Offset: 0" --data-binary @"$SRC" "$BASE/files/$ID" -o /dev/null -w "upload http %{http_code}\n"

echo "=== 2) 建作业（越界参数：merge_gap=99 应被钳制到 5） ==="
JOB=$(curl -s -X POST -H "Content-Type: application/json" \
  -d "{\"upload_id\": \"$ID\", \"params\": {\"sensitivity\": \"high\", \"clip_save_limit_min\": 30, \"clip_padding_sec\": 1.5, \"clip_merge_gap_sec\": 99}}" "$BASE/api/jobs")
JOBID=$(echo "$JOB" | $PY -c 'import json,sys; print(json.load(sys.stdin)["job_id"])')
echo "job_id=$JOBID"
curl -s "$BASE/api/jobs/$JOBID" | $PY -c 'import json,sys; d=json.load(sys.stdin); print("engine:", d["engine"], "tier:", d["tier"])'

echo "=== 3) SSE 进度（前 8 秒） ==="
curl -s -N --max-time 8 "$BASE/api/jobs/$JOBID/progress" | head -4 || true

echo "=== 4) 轮询到完成 ==="
for i in $(seq 1 90); do
  ST=$(curl -s "$BASE/api/jobs/$JOBID" | $PY -c 'import json,sys; d=json.load(sys.stdin); print(d["status"], d.get("progress"))')
  echo "poll $i: $ST"
  case "$ST" in done*|failed*|canceled*) break;; esac
  sleep 5
done

echo "=== 5) 报告参数快照（看钳制结果） ==="
curl -s "$BASE/api/jobs/$JOBID/report" | $PY -c 'import json,sys; d=json.load(sys.stdin); print(json.dumps(d.get("params", {}), ensure_ascii=False, indent=1))'

echo "=== 6) 复核前两条事件 ==="
IDS=$(curl -s "$BASE/api/jobs/$JOBID/events?limit=2" | $PY -c 'import json,sys; print(" ".join(str(e["id"]) for e in json.load(sys.stdin)["events"]))')
E1=$(echo "$IDS" | awk '{print $1}')
E2=$(echo "$IDS" | awk '{print $2}')
curl -s -X PUT -H "Content-Type: application/json" -d '{"review": "是"}' "$BASE/api/jobs/$JOBID/events/$E1/review"; echo
curl -s -X PUT -H "Content-Type: application/json" -d '{"review": "不是"}' "$BASE/api/jobs/$JOBID/events/$E2/review"; echo
curl -s "$BASE/api/jobs/$JOBID/events?limit=2" | $PY -c 'import json,sys; print([(e["id"], e["review"]) for e in json.load(sys.stdin)["events"]])'

echo "=== 7) 片段 Range 播放 ==="
CLIP=$(curl -s "$BASE/api/jobs/$JOBID/events?limit=20" | $PY -c 'import json,sys; es=json.load(sys.stdin)["events"]; print(next((e["clip_id"] for e in es if e["clip_id"]), 0))')
curl -s -D - -o /dev/null -H "Range: bytes=0-1023" "$BASE/api/jobs/$JOBID/clips/$CLIP" | tr -d '\r' | grep -i -E '^(HTTP|content-range|content-type)'

echo "=== 8) 取消测试 ==="
RESP2=$(curl -s -i -X POST -H "Upload-Length: $SIZE" -H "Upload-Metadata: filename $B64" "$BASE/files/")
ID2=$(echo "$RESP2" | tr -d '\r' | grep -i '^location:' | awk '{print $2}' | sed 's|.*/||')
curl -s -X PATCH -H "Content-Type: application/offset+octet-stream" -H "Upload-Offset: 0" --data-binary @"$SRC" "$BASE/files/$ID2" -o /dev/null
JOB2=$(curl -s -X POST -H "Content-Type: application/json" -d "{\"upload_id\": \"$ID2\", \"params\": {}}" "$BASE/api/jobs")
JOBID2=$(echo "$JOB2" | $PY -c 'import json,sys; print(json.load(sys.stdin)["job_id"])')
sleep 3
curl -s -X POST "$BASE/api/jobs/$JOBID2/cancel"; echo
sleep 2
curl -s "$BASE/api/jobs/$JOBID2" | $PY -c 'import json,sys; print("canceled job status:", json.load(sys.stdin)["status"])'

echo "=== 9) 删除第一个作业 ==="
curl -s -X DELETE "$BASE/api/jobs/$JOBID"; echo
curl -s -o /dev/null -w "report after delete: %{http_code}\n" "$BASE/api/jobs/$JOBID/report"

echo "=== 10) 历史 ==="
curl -s "$BASE/api/history" | $PY -c 'import json,sys; d=json.load(sys.stdin); print("history:", [(j["id"][:8], j["status"]) for j in d["jobs"]])'
