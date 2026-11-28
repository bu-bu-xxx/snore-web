"""M1.1 音频工具层：解码/重采样到 16kHz 单声道，与基础统计。

使用 PyAV（av）流式解码；坏帧/尾部问题以计数与字段形式暴露给上层（对应 F9 完整性提示）。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

import av
import numpy as np

from .constants import HOP_SAMPLES, SAMPLE_RATE, WINDOW_SAMPLES


class DecodeError(Exception):
    """音频无法解码或格式不支持。"""


@dataclass
class DecodedAudio:
    samples: np.ndarray              # float32, 取值 [-1, 1], 16kHz 单声道
    sample_rate: int
    duration_sec: float              # 实际解出的时长
    declared_duration_sec: Optional[float]  # 容器元数据声明时长（可能为 None）
    decode_errors: int               # 解码过程中捕获的错误帧/包数


def decode_audio(path: str, target_rate: int = SAMPLE_RATE) -> DecodedAudio:
    """解码任意支持格式的音频为 16kHz 单声道 float32。

    支持 m4a/wav/mp3/aac/ogg 等（依赖 ffmpeg）。解码中途遇到坏帧不中断，
    尽力解出剩余部分并计数，交由上层生成"解码出现 N 处错误"类提示。
    """
    try:
        container = av.open(str(path))
    except av.AVError as exc:
        raise DecodeError(f"无法打开音频文件：{exc}") from exc

    try:
        stream = container.streams.audio[0]
    except (IndexError, AttributeError) as exc:
        raise DecodeError("文件中没有音频流") from exc

    declared: Optional[float] = None
    try:
        if stream.duration is not None and stream.time_base is not None:
            declared = float(stream.duration * stream.time_base)
    except Exception:
        declared = None

    resampler = av.AudioResampler(format="flt", layout="mono", rate=target_rate)
    chunks: list[np.ndarray] = []
    errors = 0
    try:
        for frame in container.decode(stream):
            try:
                for resampled in resampler.resample(frame):
                    chunks.append(resampled.to_ndarray().reshape(-1))
            except av.AVError:
                errors += 1
    except av.AVError:
        # 致命解码错误：保留已解出的部分（报告"结尾可能不完整"）
        errors += 1
    for resampled in resampler.resample(None):  # flush
        chunks.append(resampled.to_ndarray().reshape(-1))

    samples = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)
    container.close()

    return DecodedAudio(
        samples=samples,
        sample_rate=target_rate,
        duration_sec=float(samples.size / target_rate),
        declared_duration_sec=declared,
        decode_errors=errors,
    )


def window_stats(samples: np.ndarray, win: int = WINDOW_SAMPLES, hop: int = HOP_SAMPLES):
    """逐窗统计：RMS（dBFS）与峰值绝对值。窗口网格与打分窗口对齐。"""
    n = samples.size
    n_win = 1 + (n - win) // hop if n >= win else 0
    rms_db = np.zeros(n_win, dtype=np.float64)
    peak = np.zeros(n_win, dtype=np.float32)
    for i in range(n_win):
        seg = samples[i * hop : i * hop + win]
        rms = np.sqrt(np.mean(seg.astype(np.float64) ** 2))
        rms_db[i] = 20.0 * np.log10(max(rms, 1e-9))
        peak[i] = np.max(np.abs(seg))
    return rms_db, peak
