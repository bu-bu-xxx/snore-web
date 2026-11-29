"""M2 L1 部署者配置：加载/校验/生效值/参数钳制（对应设计文档 §6）。

格式：INI 风格 key=value，# 注释；`locked.<key> = 原因` 表示锁定该项。
配置在服务启动时加载一次，运行中修改需重启（v1 不做热重载）。
"""

from __future__ import annotations

import configparser
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

# L1 默认值（与《项目启动设计提示词》§4/§5 一致）
DEFAULT_CONFIG: dict[str, Any] = {
    # 使用者能感知的默认值
    "sensitivity": "standard",
    "clip_save_limit_min": 0,        # 0 = 不限
    "clip_padding_sec": 1,
    "clip_merge_gap_sec": 1,
    "keep_original": False,
    "retention_days": 30,            # 0 = 永久
    "remember_last": True,
    # 使用者能感知的限制
    "max_file_mb": 2048,
    "min_duration_min": 10,
    "max_duration_min": 840,
    "allowed_formats": "m4a,wav,mp3,aac,ogg",
    "allow_export": True,
    "allow_review": True,
    "allow_recalc": False,
    "access_password": "",
    "dark_mode": "auto",             # off / on / auto
    # 使用者感知不到的运行项
    "detection_engine": "yamnet_dsp",
    "max_parallel_jobs": 1,
    "analysis_timeout_min": 240,
    "checkpoint_windows": 600,
    "storage_dir": "data",
    "model_path": "models/yamnet.tflite",
    "log_level": "info",
    "timezone": "local",
}

_INT_KEYS = {
    "clip_save_limit_min", "retention_days", "max_file_mb", "min_duration_min",
    "max_duration_min", "max_parallel_jobs", "analysis_timeout_min", "checkpoint_windows",
}
_FLOAT_KEYS = {"clip_padding_sec", "clip_merge_gap_sec"}
_BOOL_KEYS = {"keep_original", "remember_last", "allow_export", "allow_review", "allow_recalc"}


@dataclass
class DeployerConfig:
    values: dict[str, Any] = field(default_factory=dict)
    locked: dict[str, str] = field(default_factory=dict)  # key -> 原因

    def get(self, key: str) -> Any:
        return self.values[key]


def load_config(path: Optional[str]) -> DeployerConfig:
    values = dict(DEFAULT_CONFIG)
    locked: dict[str, str] = {}
    if path and Path(path).exists():
        text = Path(path).read_text(encoding="utf-8")
        # 兼容无节头的纯 key=value 文件（设计文档：纯文本、带注释）
        if not any(line.strip().startswith("[") for line in text.splitlines()):
            text = "[defaults]\n" + text
        parser = configparser.ConfigParser(interpolation=None)
        parser.read_string(text)
        for section in parser.sections():
            for key, raw in parser.items(section):
                full = key if section.lower() in ("defaults", "default") else f"{section}.{key}"
                raw = _strip_inline_comment(raw)
                if full.startswith("locked."):
                    k = full[len("locked."):]
                    locked[k] = raw
                    continue
                if full in values:
                    values[full] = _coerce(full, raw)
    return DeployerConfig(values=values, locked=locked)


_COMMENT_RE = re.compile(r"\s+#.*$")


def _strip_inline_comment(raw: str) -> str:
    """去掉行尾注释（` # 注释`）；# 前必须有空白，避免误伤口令里紧贴的 #。

    configparser 默认不认行尾注释，样例配置里的 `key = 值   # 注释` 会把注释
    一起当值（布尔/数字解析失败、枚举值变脏），这里在解析前统一去掉。
    值为空、后面只跟注释时（`key =   # 注释`），configparser 会把注释留在值里，
    因此以 # 开头的值整体视为注释。
    """
    raw = raw.strip()
    if raw.startswith("#"):
        return ""
    return _COMMENT_RE.sub("", raw).strip()


def _coerce(key: str, raw: str) -> Any:
    if key in _INT_KEYS:
        return int(raw)
    if key in _FLOAT_KEYS:
        return float(raw)
    if key in _BOOL_KEYS:
        return raw.strip().lower() in ("1", "true", "yes", "on")
    return raw.strip()


def clamp_params(
    requested: dict[str, Any],
    cfg: DeployerConfig,
) -> dict[str, Any]:
    """L2 参数 → 完整快照（含 default/user/clamped/locked 标记，设计文档 §6.4）。

    返回 {param: {"value": ..., "flag": "default|user|clamped", "locked": bool}}。
    """
    tier = str(requested.get("sensitivity") or cfg.get("sensitivity"))
    if tier not in ("low", "standard", "high"):
        tier = cfg.get("sensitivity")
    out = {"sensitivity": _snap(tier, "user" if "sensitivity" in requested else "default")}

    for key, default in (
        ("clip_save_limit_min", cfg.get("clip_save_limit_min")),
        ("clip_padding_sec", cfg.get("clip_padding_sec")),
        ("clip_merge_gap_sec", cfg.get("clip_merge_gap_sec")),
        ("keep_original", cfg.get("keep_original")),
    ):
        if key in cfg.locked:
            out[key] = _snap(default, "default", locked=True)
            continue
        if key not in requested or requested[key] is None:
            out[key] = _snap(default, "default")
            continue
        val = requested[key]
        if key in ("clip_padding_sec", "clip_merge_gap_sec"):
            raw = float(val)
            val = max(0.0, min(5.0, raw))
        elif key == "clip_save_limit_min":
            raw = int(val)
            val = max(0, raw)
        else:
            raw = bool(val)
            val = raw
        flag = "user" if val == raw else "clamped"
        out[key] = _snap(val, flag)
    # 入睡时间：纯展示参数，不钳制
    sleep = requested.get("sleep_time")
    out["sleep_time"] = _snap(sleep if sleep else None, "user" if sleep else "default")
    return out


def _snap(value: Any, flag: str, locked: bool = False) -> dict[str, Any]:
    return {"value": value, "flag": flag, "locked": locked}


def user_visible_config(cfg: DeployerConfig) -> dict[str, Any]:
    """F14 说明页展示的"影响使用的那部分"配置（不含技术运行项）。"""
    keys = [
        "sensitivity", "clip_save_limit_min", "clip_padding_sec", "clip_merge_gap_sec",
        "retention_days", "keep_original", "max_file_mb", "min_duration_min",
        "max_duration_min", "allowed_formats", "allow_export", "allow_review",
        "allow_recalc", "access_password", "dark_mode", "detection_engine",
    ]
    out = {}
    for k in keys:
        out[k] = {"value": cfg.get(k), "locked": k in cfg.locked}
    return out
