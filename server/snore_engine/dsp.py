"""M1.3 DSP 启发式打分（方案 A+B 的 B 部分 / 纯 DSP 兜底）。

思路（参考 snore-detection-api）：
1. 30–300Hz 带通滤波（鼾声能量集中频带）；
2. 窗内低频能量：每 15600 样本窗（0.975s）带通 RMS → dBFS → 线性映射到 0–1
   （ENERGY_FLOOR_DB / ENERGY_CEIL_DB 为初始参数，待标定）；
3. 周期性：鼾声有呼吸节奏（0.2–1Hz 包络调制），取窗中心 ±5s 上下文的
   0.1s 帧能量包络做自相关，取 0.5–5s 滞后内的最大归一化相关系数；
4. 最终分数 = 0.5 * 能量分 + 0.5 * 周期分（内部权重，待标定）。
"""

from __future__ import annotations

import numpy as np
from scipy.signal import butter, sosfilt

from .constants import HOP_SAMPLES, SAMPLE_RATE, WINDOW_SAMPLES

LOW_HZ = 30.0
HIGH_HZ = 300.0
ENV_HOP_SEC = 0.1          # 包络帧步进
ENV_WIN_SEC = 0.3          # 包络帧窗长
ENERGY_FLOOR_DB = -70.0    # 能量分映射下界（初始值，待标定）
ENERGY_CEIL_DB = -30.0     # 能量分映射上界（初始值，待标定）
PERIOD_MIN_SEC = 0.5       # 周期自相关滞后下限（0.2–1Hz 呼吸节奏）
PERIOD_MAX_SEC = 5.0
CTX_HALF_SEC = 5.0         # 周期分上下文半径（±5s）


def _bandpass(samples: np.ndarray, sr: int = SAMPLE_RATE) -> np.ndarray:
    sos = butter(4, [LOW_HZ, HIGH_HZ], btype="band", output="sos", fs=sr)
    return sosfilt(sos, samples)


def _periodicity_score(env: np.ndarray, env_hop: float) -> float:
    """env：0.1s 帧能量序列；返回 0.5–5s 滞后内最大归一化自相关。"""
    n = env.size
    lag_min = max(1, int(PERIOD_MIN_SEC / env_hop))
    lag_max = min(n - 1, int(PERIOD_MAX_SEC / env_hop))
    if n < lag_min + 2:
        return 0.0
    x = env - env.mean()
    denom = float(np.dot(x, x)) + 1e-12
    best = 0.0
    for lag in range(lag_min, lag_max + 1):
        c = float(np.dot(x[:-lag], x[lag:])) / denom
        if c > best:
            best = c
    return float(np.clip(best, 0.0, 1.0))


def dsp_scores(
    samples: np.ndarray,
    sr: int = SAMPLE_RATE,
    win: int = WINDOW_SAMPLES,
    hop: int = HOP_SAMPLES,
    progress_cb=None,
) -> np.ndarray:
    """返回逐窗 DSP 分数（0–1），窗口网格与 YAMNet 打分一致。

    progress_cb(done, total)：每 600 窗回调一次。
    """
    n = samples.size
    if n < win:
        return np.zeros(0, dtype=np.float64)
    bp = _bandpass(samples, sr)

    # 0.1s 帧能量包络（cumsum 滑动窗，O(N)）
    bp2 = bp.astype(np.float64) ** 2
    cs = np.empty(bp2.size + 1)
    cs[0] = 0.0
    np.cumsum(bp2, out=cs[1:])
    env_hop = max(1, int(sr * ENV_HOP_SEC))
    env_win = int(sr * ENV_WIN_SEC)
    starts = np.arange(0, bp2.size - env_win + 1, env_hop)
    env = np.sqrt((cs[starts + env_win] - cs[starts]) / env_win)

    n_win = 1 + (n - win) // hop
    ctx = int(CTX_HALF_SEC / ENV_HOP_SEC)
    scores = np.empty(n_win, dtype=np.float64)
    for i in range(n_win):
        seg = bp[i * hop : i * hop + win]
        r = np.sqrt(np.mean(seg.astype(np.float64) ** 2))
        e_db = 20.0 * np.log10(max(r, 1e-9))
        score_e = float(
            np.clip((e_db - ENERGY_FLOOR_DB) / (ENERGY_CEIL_DB - ENERGY_FLOOR_DB), 0.0, 1.0)
        )
        c = int(((i * hop) / sr) / ENV_HOP_SEC)
        score_p = _periodicity_score(env[max(0, c - ctx) : c + ctx], ENV_HOP_SEC)
        scores[i] = 0.5 * score_e + 0.5 * score_p
        if progress_cb is not None and (i + 1) % 600 == 0:
            progress_cb(i + 1, n_win)
    return scores
