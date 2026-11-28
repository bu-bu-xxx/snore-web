#!/usr/bin/env bash
# M4 F10 重算重测：启用 allow_recalc 后对已有 done 作业执行 standard→high
set -euo pipefail
PY=/root/miniconda3/envs/snore/bin/python
BASE=http://127.0.0.1:8000
JOBID=${1:?usage: m4_recalc_retest.sh <job_id>}

mkdir -p /root/autodl-tmp/snore-web/config
cat > /root/autodl-tmp/snore-web/config/deployer.conf <<'EOF'
allow_recalc = true
EOF
/root/autodl-tmp/snore-web/scripts/restart_server.sh

echo "=== recalc standard -> high ==="
curl -s -X POST -H "Content-Type: application/json" -d '{"tier": "high"}' "$BASE/api/jobs/$JOBID/recalc"; echo

for i in $(seq 1 40); do
  R=$(curl -s "$BASE/api/jobs/$JOBID/report")
  DONE=$(echo "$R" | $PY -c 'import json,sys; print(1 if "recalc" in json.load(sys.stdin) else 0)')
  echo "wait $i: recalc=$DONE"
  [ "$DONE" = "1" ] && break
  sleep 3
done

echo "=== 报告 ==="
curl -s "$BASE/api/jobs/$JOBID/report" | $PY -c 'import json,sys; d=json.load(sys.stdin); print(json.dumps({"tier": d["tier"], "cards": d["cards"], "recalc": d.get("recalc")}, ensure_ascii=False, indent=1))'

echo "=== 复核继承与片段 ==="
curl -s "$BASE/api/jobs/$JOBID/events?limit=500" | $PY -c 'import json,sys; es=json.load(sys.stdin)["events"]; print("total:", len(es), "reviews:", [(e["id"], e["review"]) for e in es if e["review"]], "with clip:", sum(1 for e in es if e["clip_id"]))'
