#!/usr/bin/env bash
# M4 测试：F10 重算（在服务器执行）——上传→分析→复核→重算→校验对比与复核继承
set -euo pipefail
PY=/root/miniconda3/envs/snore/bin/python
BASE=http://127.0.0.1:8000
SRC=/root/autodl-tmp/snore-web/data/synthetic_1h_seed42.wav
SIZE=$(stat -c%s "$SRC")
B64=$(echo -n synthetic.wav | base64 -w0)

RESP=$(curl -s -i -X POST -H "Upload-Length: $SIZE" -H "Upload-Metadata: filename $B64" "$BASE/files/")
ID=$(echo "$RESP" | tr -d '\r' | grep -i '^location:' | awk '{print $2}' | sed 's|.*/||')
curl -s -X PATCH -H "Content-Type: application/offset+octet-stream" -H "Upload-Offset: 0" --data-binary @"$SRC" "$BASE/files/$ID" -o /dev/null
JOB=$(curl -s -X POST -H "Content-Type: application/json" -d "{\"upload_id\": \"$ID\", \"params\": {\"sensitivity\": \"standard\"}}" "$BASE/api/jobs")
JOBID=$(echo "$JOB" | $PY -c 'import json,sys; print(json.load(sys.stdin)["job_id"])')
echo "job_id=$JOBID"

for i in $(seq 1 90); do
  ST=$(curl -s "$BASE/api/jobs/$JOBID" | $PY -c 'import json,sys; d=json.load(sys.stdin); print(d["status"])')
  echo "poll $i: $ST"
  [ "$ST" = "done" ] && break
  sleep 5
done

echo "=== 复核第一条事件（重算后应继承） ==="
E1=$(curl -s "$BASE/api/jobs/$JOBID/events?limit=1" | $PY -c 'import json,sys; print(json.load(sys.stdin)["events"][0]["id"])')
curl -s -X PUT -H "Content-Type: application/json" -d '{"review": "是"}' "$BASE/api/jobs/$JOBID/events/$E1/review"; echo

echo "=== 重算：standard → high ==="
curl -s -X POST -H "Content-Type: application/json" -d '{"tier": "high"}' "$BASE/api/jobs/$JOBID/recalc"; echo

echo "=== 轮询到 recalc 完成 ==="
for i in $(seq 1 60); do
  R=$(curl -s "$BASE/api/jobs/$JOBID/report")
  DONE=$(echo "$R" | $PY -c 'import json,sys; print(1 if "recalc" in json.load(sys.stdin) else 0)')
  echo "wait $i: recalc=$DONE"
  [ "$DONE" = "1" ] && break
  sleep 5
done

echo "=== 报告：tier / recalc / cards ==="
curl -s "$BASE/api/jobs/$JOBID/report" | $PY -c 'import json,sys; d=json.load(sys.stdin); print(json.dumps({"tier": d["tier"], "cards": d["cards"], "recalc": d.get("recalc")}, ensure_ascii=False, indent=1))'

echo "=== 复核继承检查（应仍有 1 条"是"） ==="
curl -s "$BASE/api/jobs/$JOBID/events?limit=500" | $PY -c 'import json,sys; es=json.load(sys.stdin)["events"]; print("total:", len(es), "reviews:", [(e["id"], e["review"]) for e in es if e["review"]])'

echo "=== 片段数 ==="
curl -s "$BASE/api/jobs/$JOBID/events?limit=500" | $PY -c 'import json,sys; es=json.load(sys.stdin)["events"]; print("events with clip:", sum(1 for e in es if e["clip_id"]))'
