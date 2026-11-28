#!/usr/bin/env bash
# 重启 FastAPI 服务（在服务器上执行：./restart_server.sh）
PY=/root/miniconda3/envs/snore/bin/python
ROOT=/root/autodl-tmp/snore-web

pkill -f 'uvicorn app.main' 2>/dev/null || true
sleep 2
cd "$ROOT/server"
setsid nohup "$PY" -m uvicorn app.main:app --host 0.0.0.0 --port 8000 \
  > "$ROOT/data/server.log" 2>&1 < /dev/null &
sleep 6
curl -s http://127.0.0.1:8000/api/health
echo
