#!/usr/bin/env bash
# M2 端到端 API 测试（在服务器执行）：tus 上传 → 建作业 → 轮询 → 报告/历史
set -euo pipefail
PY=/root/miniconda3/envs/snore/bin/python
BASE=http://127.0.0.1:8000
SRC=/root/autodl-tmp/snore-web/data/synthetic_1h_seed42.wav
SIZE=$(stat -c%s "$SRC")
B64=$(echo -n synthetic.wav | base64 -w0)

echo "=== 1) tus 创建上传 ==="
RESP=$(curl -s -i -X POST -H "Upload-Length: $SIZE" -H "Upload-Metadata: filename $B64" "$BASE/files/")
echo "--- raw response head ---"
echo "$RESP" | head -8
LOC=$(echo "$RESP" | tr -d '\r' | grep -i '^location:' | awk '{print $2}' | tr -d ' ')
ID=${LOC##*/}
echo "upload_id=$ID"

echo "=== 2) tus PATCH 全量上传（$SIZE 字节） ==="
OFFSET=$(curl -s -X PATCH -H "Content-Type: application/offset+octet-stream" -H "Upload-Offset: 0" --data-binary @"$SRC" -D - -o /dev/null "$BASE/files/$ID" | tr -d '\r' | grep -i '^upload-offset:' | awk '{print $2}' | tr -d ' ')
echo "offset=$OFFSET"

echo "=== 3) 创建作业 ==="
JOB=$(curl -s -X POST -H "Content-Type: application/json" \
  -d "{\"upload_id\": \"$ID\", \"params\": {\"sensitivity\": \"standard\"}}" "$BASE/api/jobs")
echo "$JOB"
JOBID=$(echo "$JOB" | $PY -c 'import json,sys; print(json.load(sys.stdin)["job_id"])')
echo "job_id=$JOBID"

echo "=== 4) 轮询状态 ==="
for i in $(seq 1 90); do
  ST=$(curl -s "$BASE/api/jobs/$JOBID" | $PY -c 'import json,sys; d=json.load(sys.stdin); print(d["status"], d.get("stage"), d.get("progress"))')
  echo "poll $i: $ST"
  case "$ST" in done*|failed*|canceled*) break;; esac
  sleep 5
done

echo "=== 5) 报告摘要 ==="
curl -s "$BASE/api/jobs/$JOBID/report" | $PY -c 'import json,sys; d=json.load(sys.stdin); print(json.dumps({k: d[k] for k in ("engine","tier","duration_sec","cards","integrity")}, ensure_ascii=False, indent=1))'

echo "=== 6) 事件列表前 3 条 ==="
curl -s "$BASE/api/jobs/$JOBID/events?limit=3"

echo
echo "=== 7) 历史 ==="
curl -s "$BASE/api/history" | $PY -c 'import json,sys; d=json.load(sys.stdin); print(json.dumps({"retention_days": d["retention_days"], "disk_used_bytes": d["disk_used_bytes"], "jobs": [{"id": j["id"][:8], "status": j["status"], "filename": j["filename"]} for j in d["jobs"]]}, ensure_ascii=False, indent=1))'
