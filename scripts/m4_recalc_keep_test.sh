#!/usr/bin/env bash
# M4 F10 重算（保留原始录音场景）：上传→分析(keep_original=true)→复核→重算→验证片段重切
set -euo pipefail
PY=/root/miniconda3/envs/snore/bin/python
BASE=http://127.0.0.1:8000
SRC=/root/autodl-tmp/snore-web/data/synthetic_1h_seed42.wav
SIZE=$(stat -c%s "$SRC")
B64=$(echo -n synthetic.wav | base64 -w0)

RESP=$(curl -s -i -X POST -H "Upload-Length: $SIZE" -H "Upload-Metadata: filename $B64" "$BASE/files/")
ID=$(echo "$RESP" | tr -d '\r' | grep -i '^location:' | awk '{print $2}' | sed 's|.*/||')
curl -s -X PATCH -H "Content-Type: application/offset+octet-stream" -H "Upload-Offset: 0" --data-binary @"$SRC" "$BASE/files/$ID" -o /dev/null
JOB=$(curl -s -X POST -H "Content-Type: application/json" -d "{\"upload_id\": \"$ID\", \"params\": {\"keep_original\": true}}" "$BASE/api/jobs")
JOBID=$(echo "$JOB" | $PY -c 'import json,sys; print(json.load(sys.stdin)["job_id"])')
echo "job_id=$JOBID"

for i in $(seq 1 90); do
  ST=$(curl -s "$BASE/api/jobs/$JOBID" | $PY -c 'import json,sys; print(json.load(sys.stdin)["status"])')
  echo "poll $i: $ST"
  [ "$ST" = "done" ] && break
  sleep 5
done

echo "=== 初态事件数 ==="
curl -s "$BASE/api/jobs/$JOBID/report" | $PY -c 'import json,sys; d=json.load(sys.stdin); print("tier:", d["tier"], "events:", d["cards"]["event_count"], "saved:", d["cards"]["saved_clip_sec"])'

echo "=== 复核一条 ==="
E1=$(curl -s "$BASE/api/jobs/$JOBID/events?limit=1" | $PY -c 'import json,sys; print(json.load(sys.stdin)["events"][0]["id"])')
curl -s -X PUT -H "Content-Type: application/json" -d '{"review": "不是"}' "$BASE/api/jobs/$JOBID/events/$E1/review"; echo

echo "=== 重算 high ==="
curl -s -X POST -H "Content-Type: application/json" -d '{"tier": "high"}' "$BASE/api/jobs/$JOBID/recalc"; echo
for i in $(seq 1 60); do
  R=$(curl -s "$BASE/api/jobs/$JOBID/report")
  DONE=$(echo "$R" | $PY -c 'import json,sys; print(1 if "recalc" in json.load(sys.stdin) else 0)')
  echo "wait $i: recalc=$DONE"
  [ "$DONE" = "1" ] && break
  sleep 3
done

echo "=== 重算后（期望 saved>0、片段文件存在、复核继承） ==="
curl -s "$BASE/api/jobs/$JOBID/report" | $PY -c 'import json,sys; d=json.load(sys.stdin); print(json.dumps({"tier": d["tier"], "cards": d["cards"], "recalc": d.get("recalc")}, ensure_ascii=False, indent=1))'
curl -s "$BASE/api/jobs/$JOBID/events?limit=500" | $PY -c 'import json,sys; es=json.load(sys.stdin)["events"]; print("total:", len(es), "reviews:", [(e["id"], e["review"]) for e in es if e["review"]], "with clip:", sum(1 for e in es if e["clip_id"] and not e["clip_missing"]))'
CLIP=$(curl -s "$BASE/api/jobs/$JOBID/events?limit=500" | $PY -c 'import json,sys; es=json.load(sys.stdin)["events"]; print(next((e["clip_id"] for e in es if e["clip_id"] and not e["clip_missing"]), 0))')
curl -s -o /dev/null -w "clip http: %{http_code} bytes: %{size_download}\n" "$BASE/api/jobs/$JOBID/clips/$CLIP"
