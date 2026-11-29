"""M2 FastAPI 应用：tus 上传 + 作业生命周期 + 报告/历史 + 只读配置。

运行（服务器）：uvicorn app.main:app --host 0.0.0.0 --port 8000（工作目录 server/）
作业由 supervisor 线程以子进程拉起（python -m app.worker ...），零外部依赖。
"""

from __future__ import annotations

import base64
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Optional

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse

from . import auth as auth_mod
from . import config as config_mod
from .db import DB
from .distribution import fill_distribution

ROOT = Path(os.environ.get("SNORE_ROOT", str(Path(__file__).resolve().parents[2])))
CFG_PATH = os.environ.get("SNORE_CONFIG", str(ROOT / "config" / "deployer.conf"))
DB_PATH = os.environ.get("SNORE_DB", str(ROOT / "data" / "snore.db"))
UPLOAD_DIR = ROOT / "data" / "uploads"
JOB_DIR = ROOT / "data" / "jobs"

_state: dict[str, Any] = {
    "db": None,
    "cfg": None,
    "workers": {},
    "lock": threading.Lock(),
    "auth": {"fails": 0, "locked_until": 0.0},
}


def _spawn_worker(job_id: str, input_path: str) -> None:
    row = _state["db"].get_job(job_id)
    cmd = [
        sys.executable, "-m", "app.worker",
        str(DB_PATH), job_id, input_path,
        row["params_json"], row["config_snapshot_json"], str(ROOT),
    ]
    log = JOB_DIR / job_id / "worker.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    with open(log, "ab") as f:
        f.write(f"\n--- spawn {time.time()} ---\n".encode())
        subprocess.Popen(cmd, cwd=str(ROOT / "server"), stdout=f, stderr=f)


def _supervisor() -> None:
    last_cleanup = 0.0
    while True:
        time.sleep(2)
        db: DB = _state["db"]
        cfg: config_mod.DeployerConfig = _state["cfg"]
        # 孤儿上传清理 + 保留期清理（F12）：超过 24h 未完成的上传 / 到期记录
        if time.time() - last_cleanup > 600:
            last_cleanup = time.time()
            for u in db.list_stale_uploads(86400):
                (UPLOAD_DIR / u["upload_id"]).unlink(missing_ok=True)
                db.delete_upload(u["upload_id"])
            ret = cfg.get("retention_days")
            if ret and int(ret) > 0:
                cutoff = time.time() - int(ret) * 86400
                expired = db.expired_jobs(cutoff)
                if expired:
                    for j in expired:
                        db.mark_deleted(j["id"])
                        shutil.rmtree(JOB_DIR / j["id"], ignore_errors=True)
                    db.set_meta(
                        "last_retention_cleanup",
                        json.dumps({"count": len(expired), "at": time.time()}),
                    )
        with _state["lock"]:
            # 先清理已结束的 worker 记录，再做并发上限检查（否则残留记录会堵住队列）
            for jid in list(_state["workers"]):
                j = db.get_job(jid)
                if j is None or j["status"] in ("done", "failed", "canceled", "deleted"):
                    _state["workers"].pop(jid, None)
            if len(_state["workers"]) >= int(cfg.get("max_parallel_jobs")):
                continue
            row = db.claim_next_job("supervisor")
            if row is None:
                continue
            _state["workers"][row["id"]] = time.time()
            _spawn_worker(row["id"], row["original_path"] or str(UPLOAD_DIR / row["upload_id"]))


@asynccontextmanager
async def lifespan(app: FastAPI):
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    JOB_DIR.mkdir(parents=True, exist_ok=True)
    cfg = config_mod.load_config(CFG_PATH if os.path.exists(CFG_PATH) else None)
    _state["cfg"] = cfg
    _state["db"] = DB(str(DB_PATH))
    threading.Thread(target=_supervisor, daemon=True).start()
    yield


app = FastAPI(title="鼾声 Web 版", lifespan=lifespan)


# ============ F15 口令保护（可选，部署者配置 access_password 启用） ============

@app.middleware("http")
async def require_auth(request: Request, call_next):
    cfg = _state.get("cfg")
    pw = str(cfg.get("access_password") or "") if cfg else ""
    path = request.url.path
    needs = pw and (path.startswith("/api") or path.startswith("/files"))
    is_auth_endpoint = path == "/api/auth" or path.startswith("/api/auth/")
    is_health = path == "/api/health"
    if needs and not is_auth_endpoint and not is_health:
        token = request.cookies.get(auth_mod.COOKIE, "")
        if not auth_mod.verify(token, pw):
            return JSONResponse({"detail": "需要口令"}, status_code=401)
    return await call_next(request)


@app.post("/api/auth")
async def authenticate(payload: dict) -> JSONResponse:
    cfg = _cfg()
    pw = str(cfg.get("access_password") or "")
    if not pw:
        return JSONResponse({"ok": True})
    st = _state["auth"]
    now = time.time()
    if st["locked_until"] > now:
        raise HTTPException(429, "尝试次数过多，请 15 分钟后再试")
    if payload.get("password") != pw:
        st["fails"] += 1
        if st["fails"] >= auth_mod.LOCK_AFTER:
            st["locked_until"] = now + auth_mod.LOCK_SECONDS
            st["fails"] = 0
            raise HTTPException(429, "尝试次数过多，请 15 分钟后再试")
        raise HTTPException(401, "口令不正确")
    st["fails"] = 0
    token = auth_mod.sign(pw, int(now) + auth_mod.TTL_SECONDS)
    resp = JSONResponse({"ok": True})
    resp.set_cookie(
        auth_mod.COOKIE,
        token,
        max_age=auth_mod.TTL_SECONDS,
        httponly=True,
        samesite="lax",
    )
    return resp


def _db() -> DB:
    return _state["db"]


def _cfg() -> config_mod.DeployerConfig:
    return _state["cfg"]


# ============ tus 上传（断点续传） ============

@app.post("/files/")
async def tus_create(request: Request) -> Response:
    length = request.headers.get("Upload-Length") or request.headers.get("upload-length")
    if not length or not length.isdigit():
        raise HTTPException(400, "缺少 Upload-Length")
    meta_raw = request.headers.get("Upload-Metadata", "")
    filename = "recording"
    for item in meta_raw.split(","):
        if item.startswith("filename "):
            try:
                filename = base64.b64decode(item.split(" ", 1)[1]).decode("utf-8", "replace")
            except Exception:
                pass
    upload_id = uuid.uuid4().hex
    (UPLOAD_DIR / upload_id).write_bytes(b"")
    _db().upsert_upload(upload_id, int(length), filename)
    return Response(
        status_code=201,
        headers={"Location": f"/files/{upload_id}", "Tus-Resumable": "1.0.0"},
    )


@app.patch("/files/{upload_id}")
async def tus_patch(upload_id: str, request: Request) -> Response:
    row = _db().get_upload(upload_id)
    if row is None:
        raise HTTPException(404, "上传不存在")
    offset = int(request.headers.get("Upload-Offset", "0"))
    if offset != row["offset"]:
        raise HTTPException(409, "偏移不一致")
    body = await request.body()
    path = UPLOAD_DIR / upload_id
    with open(path, "r+b") as f:
        f.seek(offset)
        f.write(body)
    _db().set_upload_offset(upload_id, offset + len(body))
    return Response(status_code=204, headers={"Upload-Offset": str(offset + len(body)), "Tus-Resumable": "1.0.0"})


# ============ 作业 ============

def _ffprobe_duration(path: str) -> Optional[float]:
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
        capture_output=True, text=True,
    )
    try:
        return float(r.stdout.strip())
    except ValueError:
        return None


@app.post("/api/jobs")
async def create_job(payload: dict) -> dict:
    db, cfg = _db(), _cfg()
    upload_id = payload.get("upload_id")
    up = db.get_upload(upload_id) if upload_id else None
    if up is None:
        raise HTTPException(404, "上传不存在")
    if up["offset"] < up["size"]:
        raise HTTPException(400, "上传未完成")
    src = UPLOAD_DIR / upload_id
    if not src.exists():
        raise HTTPException(400, "上传文件缺失")

    # 限制校验（L1）
    size_mb = up["size"] / (1024 * 1024)
    if size_mb > float(cfg.get("max_file_mb")):
        raise HTTPException(400, f"文件超过 {cfg.get('max_file_mb')} MB 上限")
    ext = (up["filename"] or "").rsplit(".", 1)[-1].lower()
    allowed = [x.strip() for x in str(cfg.get("allowed_formats")).split(",")]
    if ext not in allowed:
        raise HTTPException(400, f"不支持该音频格式（支持 {', '.join(allowed)}）")
    duration = _ffprobe_duration(str(src))
    if duration is None:
        raise HTTPException(400, "无法识别音频")
    if duration < float(cfg.get("min_duration_min")) * 60:
        raise HTTPException(400, "录音时长不足，无法分析")
    if duration > float(cfg.get("max_duration_min")) * 60:
        raise HTTPException(400, "录音超过时长上限")

    # L2 快照（钳制 + 锁定）
    params_snapshot = config_mod.clamp_params(payload.get("params") or {}, cfg)
    tier = params_snapshot["sensitivity"]["value"]
    job_id = uuid.uuid4().hex
    job_root = JOB_DIR / job_id
    job_root.mkdir(parents=True, exist_ok=True)
    dest = job_root / f"original.{ext}"
    shutil.move(str(src), str(dest))
    db.upsert_upload(upload_id, up["size"], up["filename"])  # 保留记录，offset 不动
    db.create_job(
        job_id=job_id,
        upload_id=upload_id,
        filename=up["filename"],
        size_bytes=up["size"],
        duration_sec=round(duration, 3),
        params_snapshot=params_snapshot,
        config_snapshot={
            "detection_engine": cfg.get("detection_engine"),
            "fusion_w_yamnet": float(os.environ.get("SNORE_FUSION_W", "0.4")),
            "max_parallel_jobs": cfg.get("max_parallel_jobs"),
        },
        engine=str(cfg.get("detection_engine")),
        tier=tier,
    )
    db.update_job(job_id, original_path=str(dest))
    return {"job_id": job_id}


@app.get("/api/jobs/{job_id}")
async def get_job(job_id: str) -> dict:
    row = _db().get_job(job_id)
    if row is None:
        raise HTTPException(404, "作业不存在或已删除")
    d = dict(row)
    d.pop("params_json", None)
    d.pop("config_snapshot_json", None)
    return d


@app.get("/api/jobs/{job_id}/progress")
async def job_progress(job_id: str, request: Request) -> StreamingResponse:
    async def stream():
        last = None
        while True:
            if await request.is_disconnected():
                break
            row = _db().get_job(job_id)
            if row is None:
                yield f"data: {json.dumps({'status': 'deleted'})}\n\n"
                break
            payload = {
                "status": row["status"], "stage": row["stage"],
                "progress": row["progress"], "error": row["error"],
            }
            if payload != last:
                yield f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"
                last = payload
            if row["status"] in ("done", "failed", "canceled"):
                break
            import asyncio
            await asyncio.sleep(1)

    return StreamingResponse(stream(), media_type="text/event-stream")


@app.post("/api/jobs/{job_id}/cancel")
async def cancel_job(job_id: str) -> dict:
    row = _db().get_job(job_id)
    if row is None:
        raise HTTPException(404)
    if row["status"] in ("done", "failed", "canceled"):
        return {"ok": False, "reason": f"状态为 {row['status']}"}
    _db().update_job(job_id, status="canceled")
    return {"ok": True}


@app.post("/api/jobs/{job_id}/retry")
async def retry_job(job_id: str) -> dict:
    row = _db().get_job(job_id)
    if row is None:
        raise HTTPException(404)
    if row["status"] not in ("failed", "canceled"):
        return {"ok": False, "reason": f"状态为 {row['status']}"}
    _db().update_job(job_id, status="queued", error=None)
    return {"ok": True}


# ============ 报告 / 事件 / 片段 / 复核 ============

@app.get("/api/jobs/{job_id}/report")
async def get_report(job_id: str) -> dict:
    row = _db().get_job(job_id)
    if row is None:
        raise HTTPException(404, "这条记录已删除")
    if row["status"] != "done":
        raise HTTPException(409, f"作业状态: {row['status']}")
    report_file = JOB_DIR / job_id / "report.json"
    if report_file.exists():
        data = json.loads(report_file.read_text(encoding="utf-8"))
        # 旧报告没有 distribution_bucket_sec：按新版"时长灵活分桶"规则现场重算分布，
        # 让老记录的柱子宽度、刻度、点击筛选也和录音时长一致。
        if not data.get("distribution_bucket_sec"):
            duration = float(data.get("duration_sec") or row["duration_sec"] or 0.0)
            rows = _db().list_events(job_id, limit=1000000)
            buckets, counts, span = fill_distribution(rows, duration)
            data["distribution_30min"] = [round(b, 1) for b in buckets]
            data["distribution_counts_30min"] = counts
            data["distribution_bucket_sec"] = round(span, 3)
        # 重算时是否还能重新切片（原始录音分析完默认会删，重算就不能重建片段了）
        data["original_available"] = bool(row["original_path"]) and Path(row["original_path"]).exists()
        return data
    return {"job_id": job_id, "status": "done", "original_available": False}


@app.get("/api/jobs/{job_id}/events")
async def list_events(job_id: str, offset: int = 0, limit: int = 500) -> dict:
    db = _db()
    rows = db.list_events(job_id, limit=limit, offset=offset)
    return {"total": db.count_events(job_id), "events": [dict(r) for r in rows]}


@app.get("/api/jobs/{job_id}/clips/{clip_id}")
async def get_clip(job_id: str, clip_id: int):
    row = _db().get_clip(job_id, clip_id)
    if row is None or not row["path"]:
        raise HTTPException(404, "该片段未保存成功（不等于未检测到）")
    return FileResponse(row["path"], media_type="audio/mp4", filename=f"{clip_id:04d}.m4a")


@app.put("/api/jobs/{job_id}/events/{event_id}/review")
async def set_review(job_id: str, event_id: int, payload: dict) -> dict:
    review = payload.get("review")
    if review not in ("是", "不是", "不确定", None):
        raise HTTPException(400, "复核取值须为 是/不是/不确定")
    _db().set_review(job_id, event_id, review)
    return {"ok": True}


# ============ 历史 / 删除 / 配置 ============

@app.get("/api/history")
async def history() -> dict:
    db, cfg = _db(), _cfg()
    rows = db.list_jobs()
    used = sum(r["size_bytes"] or 0 for r in rows)
    jobs = []
    for r in rows:
        d = dict(r)
        d.pop("params_json", None)
        d.pop("config_snapshot_json", None)
        agg = db.conn.execute(
            "SELECT COUNT(*) AS c, COALESCE(SUM(end_sec-start_sec),0) AS s"
            " FROM events WHERE job_id=?",
            (r["id"],),
        ).fetchone()
        flags = db.conn.execute(
            "SELECT COUNT(*) FROM integrity_flags WHERE job_id=?", (r["id"],)
        ).fetchone()[0]
        d["event_count"] = agg["c"]
        d["event_total_sec"] = round(agg["s"], 1)
        d["integrity_count"] = flags
        jobs.append(d)
    out = {
        "retention_days": cfg.get("retention_days"),
        "disk_used_bytes": used,
        "jobs": jobs,
    }
    cleanup_meta = db.get_meta("last_retention_cleanup")
    if cleanup_meta:
        out["last_retention_cleanup"] = json.loads(cleanup_meta)
    return out


@app.delete("/api/jobs/{job_id}")
async def delete_job(job_id: str) -> dict:
    db = _db()
    row = db.get_job(job_id)
    if row is None:
        raise HTTPException(404, "这条记录已删除")
    db.mark_deleted(job_id)
    shutil.rmtree(JOB_DIR / job_id, ignore_errors=True)
    return {"ok": True}


@app.get("/api/config")
async def effective_config() -> dict:
    return config_mod.user_visible_config(_cfg())


@app.post("/api/jobs/{job_id}/recalc")
async def recalc_job(job_id: str, payload: dict) -> dict:
    """F10 调整参数并重算：仅阈值/档位类参数，复用窗口分数缓存（不重新分析音频）。"""
    import subprocess as sp

    row = _db().get_job(job_id)
    if row is None:
        raise HTTPException(404, "这条记录已删除")
    if not _cfg().get("allow_recalc"):
        raise HTTPException(403, "部署者已关闭调整重算")
    tier = payload.get("tier")
    if tier not in ("low", "standard", "high"):
        raise HTTPException(400, "档位须为 low / standard / high")
    if row["status"] != "done":
        raise HTTPException(409, f"作业状态: {row['status']}")
    log = JOB_DIR / job_id / "recalc.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    with open(log, "ab") as f:
        f.write(f"\n--- recalc {time.time()} tier={tier} ---\n".encode())
        sp.Popen(
            [sys.executable, "-m", "app.recalc", str(DB_PATH), job_id, tier, str(ROOT)],
            cwd=str(ROOT / "server"),
            stdout=f,
            stderr=f,
        )
    return {"ok": True, "note": "已开始按新参数重新整理事件（未重新分析音频）"}


@app.get("/api/jobs/{job_id}/export.json")
async def export_report(job_id: str):
    row = _db().get_job(job_id)
    if row is None:
        raise HTTPException(404)
    if not _cfg().get("allow_export"):
        raise HTTPException(403, "部署者已关闭导出")
    report_file = JOB_DIR / job_id / "report.json"
    if not report_file.exists():
        raise HTTPException(404)
    return FileResponse(str(report_file), media_type="application/json", filename=f"snore-report-{job_id[:8]}.json")


@app.get("/api/jobs/{job_id}/export.csv")
async def export_csv(job_id: str):
    row = _db().get_job(job_id)
    if row is None:
        raise HTTPException(404)
    if not _cfg().get("allow_export"):
        raise HTTPException(403, "部署者已关闭导出")
    import csv
    import io

    events_rows = _db().list_events(job_id, limit=1000000)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["序号", "开始(秒)", "结束(秒)", "时长(秒)", "峰值分数", "是否已保存片段", "复核状态"])
    for e in events_rows:
        w.writerow(
            [
                e["seq"],
                round(e["start_sec"], 3),
                round(e["end_sec"], 3),
                round(e["end_sec"] - e["start_sec"], 3),
                round(e["peak_score"], 4),
                "是" if e["clip_id"] else "否",
                e["review"] or "",
            ]
        )
    resp = Response(content="\ufeff" + buf.getvalue(), media_type="text/csv; charset=utf-8")
    resp.headers["Content-Disposition"] = f'attachment; filename="snore-events-{job_id[:8]}.csv"'
    return resp


@app.get("/api/health")
async def health() -> dict:
    return {"ok": True, "workers": len(_state["workers"])}


# ============ 前端 SPA 静态托管（构建产物在 web/dist，注意此段须在文件末尾、所有 API 路由之后） ============
from fastapi.staticfiles import StaticFiles  # noqa: E402

WEB_DIST = ROOT / "web" / "dist"

if WEB_DIST.exists():
    app.mount("/assets", StaticFiles(directory=str(WEB_DIST / "assets")), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    async def spa(path: str):
        if path.startswith(("api/", "files/")):
            raise HTTPException(404)
        f = WEB_DIST / path
        if path and f.is_file():
            return FileResponse(str(f))
        # SPA 入口不缓存：每次发版 index.html 指向新的 hash 资源，缓存住旧入口会 404 白屏。
        return FileResponse(
            str(WEB_DIST / "index.html"),
            headers={"Cache-Control": "no-cache, must-revalidate"},
        )
