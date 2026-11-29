"""M2 SQLite 存储层（WAL）：作业、事件、片段、完整性标记、tus 上传状态。"""

from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path
from typing import Any, Optional

SCHEMA = """
CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    upload_id TEXT,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',      -- queued/analyzing/done/failed/canceled/deleted
    stage INTEGER NOT NULL DEFAULT 0,           -- 0-4（对齐进度页四阶段）
    progress REAL NOT NULL DEFAULT 0,           -- 0-100 单调
    filename TEXT,
    size_bytes INTEGER,
    duration_sec REAL,
    params_json TEXT NOT NULL DEFAULT '{}',     -- L2 快照（含 default/user/clamped/locked）
    config_snapshot_json TEXT NOT NULL DEFAULT '{}',
    engine TEXT,
    tier TEXT,
    error TEXT,
    original_path TEXT,
    original_kept INTEGER NOT NULL DEFAULT 0,
    deleted_at REAL
);
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    start_sec REAL NOT NULL,
    end_sec REAL NOT NULL,
    peak_score REAL NOT NULL,
    review TEXT,                                -- 是/不是/不确定/NULL
    reviewed_at REAL,
    clip_id INTEGER
);
CREATE TABLE IF NOT EXISTS clips (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT NOT NULL,
    path TEXT NOT NULL,
    start_sec REAL NOT NULL,
    end_sec REAL NOT NULL,
    duration_sec REAL NOT NULL,
    event_ids TEXT NOT NULL DEFAULT '[]',
    missing INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS integrity_flags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT NOT NULL,
    code TEXT NOT NULL,
    detail TEXT
);
CREATE TABLE IF NOT EXISTS uploads (
    upload_id TEXT PRIMARY KEY,
    size INTEGER NOT NULL,
    offset INTEGER NOT NULL DEFAULT 0,
    filename TEXT,
    metadata_json TEXT DEFAULT '{}',
    created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_job ON events(job_id);
CREATE INDEX IF NOT EXISTS idx_clips_job ON clips(job_id);
CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at);
"""


class DB:
    def __init__(self, path: str):
        self.path = path
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("PRAGMA busy_timeout=10000")
        self.conn.executescript(SCHEMA)
        self.conn.execute(
            "INSERT OR IGNORE INTO schema_version(version) VALUES (1)"
        )
        self.conn.commit()

    # ---------- jobs ----------
    def create_job(
        self,
        job_id: str,
        upload_id: str,
        filename: str,
        size_bytes: int,
        duration_sec: float,
        params_snapshot: dict[str, Any],
        config_snapshot: dict[str, Any],
        engine: str,
        tier: str,
    ) -> None:
        now = time.time()
        self.conn.execute(
            "INSERT INTO jobs(id, upload_id, created_at, updated_at, status, filename,"
            " size_bytes, duration_sec, params_json, config_snapshot_json, engine, tier)"
            " VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                job_id, upload_id, now, now, "queued", filename, size_bytes, duration_sec,
                json.dumps(params_snapshot, ensure_ascii=False),
                json.dumps(config_snapshot, ensure_ascii=False),
                engine, tier,
            ),
        )
        self.conn.commit()

    def get_job(self, job_id: str) -> Optional[sqlite3.Row]:
        return self.conn.execute(
            "SELECT * FROM jobs WHERE id=? AND (deleted_at IS NULL)", (job_id,)
        ).fetchone()

    def update_job(self, job_id: str, **fields: Any) -> None:
        fields["updated_at"] = time.time()
        cols = ", ".join(f"{k}=?" for k in fields)
        self.conn.execute(f"UPDATE jobs SET {cols} WHERE id=?", (*fields.values(), job_id))
        self.conn.commit()

    def claim_next_job(self, worker_id: str) -> Optional[sqlite3.Row]:
        """崩溃恢复：把 analyzing 超时作业与 queued 作业取一个跑。"""
        now = time.time()
        self.conn.execute(
            "UPDATE jobs SET status='queued' WHERE status='analyzing' AND updated_at < ?",
            (now - 600,),
        )
        self.conn.commit()
        row = self.conn.execute(
            "SELECT * FROM jobs WHERE status='queued' AND deleted_at IS NULL"
            " ORDER BY created_at LIMIT 1"
        ).fetchone()
        if row is None:
            return None
        self.update_job(row["id"], status="analyzing")
        return self.get_job(row["id"])

    def list_jobs(self) -> list[sqlite3.Row]:
        return self.conn.execute(
            "SELECT * FROM jobs WHERE deleted_at IS NULL ORDER BY created_at DESC"
        ).fetchall()

    def mark_deleted(self, job_id: str) -> None:
        self.conn.execute(
            "UPDATE jobs SET deleted_at=?, status='deleted', updated_at=? WHERE id=?",
            (time.time(), time.time(), job_id),
        )
        self.conn.commit()

    # ---------- events / clips / integrity ----------
    def insert_event(self, job_id: str, seq: int, start_sec: float, end_sec: float, peak: float) -> int:
        cur = self.conn.execute(
            "INSERT INTO events(job_id, seq, start_sec, end_sec, peak_score) VALUES(?,?,?,?,?)",
            (job_id, seq, start_sec, end_sec, peak),
        )
        self.conn.commit()
        return cur.lastrowid

    def insert_clip(self, job_id: str, path: str, start_sec: float, end_sec: float, duration_sec: float, event_ids: list[int], missing: int = 0) -> int:
        cur = self.conn.execute(
            "INSERT INTO clips(job_id, path, start_sec, end_sec, duration_sec, event_ids, missing)"
            " VALUES(?,?,?,?,?,?,?)",
            (job_id, path, start_sec, end_sec, duration_sec, json.dumps(event_ids), missing),
        )
        self.conn.commit()
        return cur.lastrowid

    def list_events(self, job_id: str, limit: int = 5000, offset: int = 0) -> list[sqlite3.Row]:
        return self.conn.execute(
            "SELECT e.*, c.missing AS clip_missing,"
            " c.start_sec AS clip_start_sec, c.end_sec AS clip_end_sec"
            " FROM events e LEFT JOIN clips c ON c.id = e.clip_id"
            " WHERE e.job_id=? ORDER BY e.seq LIMIT ? OFFSET ?",
            (job_id, limit, offset),
        ).fetchall()

    def list_clips(self, job_id: str) -> list[sqlite3.Row]:
        return self.conn.execute(
            "SELECT * FROM clips WHERE job_id=? ORDER BY id", (job_id,)
        ).fetchall()

    def count_events(self, job_id: str) -> int:
        return self.conn.execute(
            "SELECT COUNT(*) FROM events WHERE job_id=?", (job_id,)
        ).fetchone()[0]

    def set_review(self, job_id: str, event_id: int, review: Optional[str]) -> None:
        self.conn.execute(
            "UPDATE events SET review=?, reviewed_at=? WHERE id=? AND job_id=?",
            (review, time.time() if review else None, event_id, job_id),
        )
        self.conn.commit()

    def set_event_clip(self, job_id: str, event_id: int, clip_id: int) -> None:
        self.conn.execute(
            "UPDATE events SET clip_id=? WHERE id=? AND job_id=?",
            (clip_id, event_id, job_id),
        )
        self.conn.commit()

    def add_integrity_flag(self, job_id: str, code: str, detail: str = "") -> None:
        self.conn.execute(
            "INSERT INTO integrity_flags(job_id, code, detail) VALUES(?,?,?)",
            (job_id, code, detail),
        )
        self.conn.commit()

    def list_integrity_flags(self, job_id: str) -> list[sqlite3.Row]:
        return self.conn.execute(
            "SELECT * FROM integrity_flags WHERE job_id=?", (job_id,)
        ).fetchall()

    def replace_events_and_clips(self, job_id: str) -> None:
        """F10 重算：删除该作业全部事件与片段行（复核已在调用方继承）。"""
        self.conn.execute("DELETE FROM events WHERE job_id=?", (job_id,))
        self.conn.execute("DELETE FROM clips WHERE job_id=?", (job_id,))
        self.conn.commit()

    def replace_events_keep_clips(self, job_id: str) -> None:
        """F10 重算（原始录音已删除时）：只重建事件行，保留已有片段行/文件。

        这样重算不会把已有回听片段删掉；新事件按时间重叠映射到旧片段，
        映射不到的事件显示"未保存录音，仅统计"。
        """
        self.conn.execute("DELETE FROM events WHERE job_id=?", (job_id,))
        self.conn.commit()

    def get_clip(self, job_id: str, clip_id: int) -> Optional[sqlite3.Row]:
        return self.conn.execute(
            "SELECT * FROM clips WHERE id=? AND job_id=?", (clip_id, job_id)
        ).fetchone()

    # ---------- uploads (tus) ----------
    def upsert_upload(self, upload_id: str, size: int, filename: str, metadata_json: str = "{}") -> None:
        self.conn.execute(
            "INSERT INTO uploads(upload_id, size, offset, filename, metadata_json, created_at)"
            " VALUES(?,?,?,?,?,?)"
            " ON CONFLICT(upload_id) DO UPDATE SET size=excluded.size, filename=excluded.filename",
            (upload_id, size, 0, filename, metadata_json, time.time()),
        )
        self.conn.commit()

    def get_upload(self, upload_id: str) -> Optional[sqlite3.Row]:
        return self.conn.execute(
            "SELECT * FROM uploads WHERE upload_id=?", (upload_id,)
        ).fetchone()

    def set_upload_offset(self, upload_id: str, offset: int) -> None:
        self.conn.execute(
            "UPDATE uploads SET offset=? WHERE upload_id=?", (offset, upload_id)
        )
        self.conn.commit()

    def list_stale_uploads(self, max_age_sec: float) -> list[sqlite3.Row]:
        return self.conn.execute(
            "SELECT * FROM uploads WHERE offset < size AND created_at < ?",
            (time.time() - max_age_sec,),
        ).fetchall()

    def delete_upload(self, upload_id: str) -> None:
        self.conn.execute("DELETE FROM uploads WHERE upload_id=?", (upload_id,))
        self.conn.commit()

    # ---------- meta / 保留期 ----------
    def get_meta(self, key: str) -> Optional[str]:
        row = self.conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return row["value"] if row else None

    def set_meta(self, key: str, value: str) -> None:
        self.conn.execute(
            "INSERT INTO meta(key, value) VALUES(?,?)"
            " ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, value),
        )
        self.conn.commit()

    def expired_jobs(self, cutoff: float) -> list[sqlite3.Row]:
        return self.conn.execute(
            "SELECT * FROM jobs WHERE deleted_at IS NULL"
            " AND status IN ('done','failed','canceled') AND created_at < ?",
            (cutoff,),
        ).fetchall()
