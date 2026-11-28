#!/usr/bin/env bash
# M4 F12 保留期清理测试（在服务器执行）：
# 把一条已取消记录回拨 2 天，retention_days=1 → 重启后 supervisor 应自动删除并记录提示
set -euo pipefail
PY=/root/miniconda3/envs/snore/bin/python
BASE=http://127.0.0.1:8000
CFG=/root/autodl-tmp/snore-web/config/deployer.conf

cat > "$CFG" <<'EOF'
allow_recalc = true
retention_days = 1
EOF

$PY - <<'PYEOF'
import sqlite3
c = sqlite3.connect('/root/autodl-tmp/snore-web/data/snore.db')
c.execute("UPDATE jobs SET created_at = created_at - 200000 WHERE status='canceled' AND deleted_at IS NULL")
c.commit()
print("backdated canceled rows:", c.total_changes)
PYEOF

/root/autodl-tmp/snore-web/scripts/restart_server.sh
sleep 10

echo "=== 历史（应有 last_retention_cleanup，且 canceled 记录消失） ==="
curl -s "$BASE/api/history" | $PY -c 'import json,sys; d=json.load(sys.stdin); print(json.dumps({"retention_days": d["retention_days"], "cleanup": d.get("last_retention_cleanup"), "jobs": [(j["id"][:8], j["status"]) for j in d["jobs"]]}, ensure_ascii=False, indent=1))'

echo "=== 恢复配置（保留 allow_recalc，去掉 1 天保留） ==="
cat > "$CFG" <<'EOF'
allow_recalc = true
EOF
/root/autodl-tmp/snore-web/scripts/restart_server.sh
echo done
