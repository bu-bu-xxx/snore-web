# 鼾声 Web 版 · 单容器部署（M4）
# 构建前先在本地执行 web/ 的 npm run build（web/dist 挂载进容器）
FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY server/requirements.txt server/requirements.txt
RUN pip install --no-cache-dir -r server/requirements.txt

COPY server/ server/

ENV SNORE_ROOT=/app \
    SNORE_CONFIG=/app/config/deployer.conf \
    SNORE_DB=/app/data/snore.db

EXPOSE 8000
CMD ["python", "-m", "uvicorn", "app.main:app", "--app-dir", "server", "--host", "0.0.0.0", "--port", "8000"]
