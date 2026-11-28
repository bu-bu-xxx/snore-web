#!/usr/bin/env bash
# M4 tus 分块断点续传测试（在服务器执行）：三块 PATCH + 偏移校验（错偏移 409）+ 建作业取消
set -euo pipefail
PY=/root/miniconda3/envs/snore/bin/python
BASE=http://127.0.0.1:8000
SRC=/root/autodl-tmp/snore-web/data/synthetic_1h_seed42.wav
SIZE=$(stat -c%s "$SRC")
B64=$(echo -n synthetic.wav | base64 -w0)

RESP=$(curl -s -i -X POST -H "Upload-Length: $SIZE" -H "Upload-Metadata: filename $B64" "$BASE/files/")
ID=$(echo "$RESP" | tr -d '\r' | grep -i '^location:' | awk '{print $2}' | sed 's|.*/||')
echo "upload_id=$ID size=$SIZE"

echo "=== 块 1：0..1024 ==="
head -c 1024 "$SRC" > /tmp/c1
curl -s -X PATCH -H "Content-Type: application/offset+octet-stream" -H "Upload-Offset: 0" --data-binary @/tmp/c1 "$BASE/files/$ID" -D - -o /dev/null | tr -d '\r' | grep -i upload-offset

echo "=== 错偏移 500 → 期望 409 ==="
curl -s -o /dev/null -w "%{http_code}\n" -X PATCH -H "Content-Type: application/offset+octet-stream" -H "Upload-Offset: 500" --data-binary @/tmp/c1 "$BASE/files/$ID"

echo "=== 块 2：1024..2048 ==="
dd if="$SRC" bs=1024 skip=1 count=1 2>/dev/null > /tmp/c2
curl -s -X PATCH -H "Content-Type: application/offset+octet-stream" -H "Upload-Offset: 1024" --data-binary @/tmp/c2 "$BASE/files/$ID" -D - -o /dev/null | tr -d '\r' | grep -i upload-offset

echo "=== 块 3：2048..EOF ==="
dd if="$SRC" bs=2048 skip=1 2>/dev/null > /tmp/c3
curl -s -X PATCH -H "Content-Type: application/offset+octet-stream" -H "Upload-Offset: 2048" --data-binary @/tmp/c3 "$BASE/files/$ID" -D - -o /dev/null | tr -d '\r' | grep -i upload-offset

echo "=== 建作业（验证完整闭环）后立即取消 ==="
JOB=$(curl -s -X POST -H "Content-Type: application/json" -d "{\"upload_id\": \"$ID\", \"params\": {}}" "$BASE/api/jobs")
echo "$JOB"
JOBID=$(echo "$JOB" | $PY -c 'import json,sys; print(json.load(sys.stdin)["job_id"])')
curl -s -X POST "$BASE/api/jobs/$JOBID/cancel"; echo
sleep 2
curl -s "$BASE/api/jobs/$JOBID" | $PY -c 'import json,sys; print("status:", json.load(sys.stdin)["status"])'
rm -f /tmp/c1 /tmp/c2 /tmp/c3
