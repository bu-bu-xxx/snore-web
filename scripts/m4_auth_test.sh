#!/usr/bin/env bash
# M4 测试：F15 口令保护（在服务器执行）——启用口令→验证 401/登录/锁定/凭证→恢复无口令
set -euo pipefail
BASE=http://127.0.0.1:8000
CFG=/root/autodl-tmp/snore-web/config/deployer.conf
mkdir -p "$(dirname "$CFG")"

echo "=== 启用口令 ==="
cat > "$CFG" <<'EOF'
access_password = test123
allow_recalc = true
EOF
/root/autodl-tmp/snore-web/scripts/restart_server.sh

echo "=== 1) 无凭证访问 → 期望 401 ==="
curl -s -o /dev/null -w "%{http_code}\n" "$BASE/api/config"

echo "=== 2) 正确口令登录 → 200 + cookie ==="
curl -s -c /tmp/snore_cookie.txt -X POST -H "Content-Type: application/json" -d '{"password": "test123"}' "$BASE/api/auth"; echo

echo "=== 3) 带 cookie 访问 → 期望 200 ==="
curl -s -b /tmp/snore_cookie.txt -o /dev/null -w "%{http_code}\n" "$BASE/api/config"

echo "=== 4) 连续 5 次错误口令 → 401×4 后 429 ==="
for i in 1 2 3 4 5; do
  CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST -H "Content-Type: application/json" -d '{"password": "wrong"}' "$BASE/api/auth")
  echo "try $i: $CODE"
done

echo "=== 5) 锁定期间已有 cookie 仍可用 → 期望 200 ==="
curl -s -b /tmp/snore_cookie.txt -o /dev/null -w "%{http_code}\n" "$BASE/api/config"

echo "=== 6) 锁定期间正确口令也被拒 → 期望 429 ==="
curl -s -o /dev/null -w "%{http_code}\n" -X POST -H "Content-Type: application/json" -d '{"password": "test123"}' "$BASE/api/auth"

echo "=== 恢复无口令 ==="
cat > "$CFG" <<'EOF'
allow_recalc = true
EOF
/root/autodl-tmp/snore-web/scripts/restart_server.sh
rm -f /tmp/snore_cookie.txt
echo "done"
