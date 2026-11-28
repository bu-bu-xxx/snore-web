"""M1.2 YAMNet 打分器（方案 A 核心）。

加载 TFLite 权重（float32），对 16kHz 单声道波形按 15600 样本窗 / 7800 步进
滑窗打分，返回逐窗 "Snoring" 分数序列。窗口网格与 dsp.py、events.py 共享。
"""

from __future__ import annotations

import csv
import zipfile
from pathlib import Path
from typing import Optional

import numpy as np

from .constants import HOP_SAMPLES, SAMPLE_RATE, SNORING_CLASS_INDEX, WINDOW_SAMPLES


def load_snoring_index(class_map_csv: str) -> int:
    """从 yamnet_class_map.csv 解析 "Snoring" 类别索引（现为 38，代码内校验）。"""
    with open(class_map_csv, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            if row.get("display_name") == "Snoring":
                return int(row["index"])
    raise ValueError("class map 中未找到 Snoring 类别")


def snoring_index_from_model_zip(model_path: Path) -> Optional[int]:
    """官方 Kaggle TFLite 尾部附加 zip 内含 yamnet_label_list.txt，可据此校验索引。"""
    try:
        with zipfile.ZipFile(model_path) as z:
            name = next(n for n in z.namelist() if n.endswith("_label_list.txt"))
            labels = z.read(name).decode("utf-8").splitlines()
        for i, label in enumerate(labels):
            if label.strip() == "Snoring":
                return i
    except Exception:
        pass
    return None


def _strip_zip_attachment(model_path: Path) -> Path:
    """官方模型 = flatbuffer + 尾部 zip；老版 tflite-runtime 只认纯 flatbuffer，剥出前缀缓存。"""
    data = model_path.read_bytes()
    idx = data.rfind(b"PK\x03\x04")
    if idx > 1024 and data[:4] == b"\x1c\x00\x00\x00":
        flat = model_path.with_name(model_path.name + ".flat")
        if not flat.exists() or flat.stat().st_size != idx:
            flat.write_bytes(data[:idx])
        return flat
    return model_path


class YamnetScorer:
    """YAMNet TFLite 逐窗打分器。

    TFLite 版输入为固定长度 [B, 15600]（0.975s @16k）；优先尝试把 batch 维
    扩到 64 以批量推断，模型不支持动态 batch 时回退为逐窗调用。
    """

    def __init__(self, model_path: str, snoring_index: int = SNORING_CLASS_INDEX):
        try:
            from tflite_runtime import interpreter as tflite
        except ImportError as exc:  # pragma: no cover
            raise ImportError("缺少 tflite-runtime，请 pip install tflite-runtime") from exc

        orig = Path(model_path)
        self._flat_path = _strip_zip_attachment(orig)
        self.interp = tflite.Interpreter(model_path=str(self._flat_path))
        self.interp.allocate_tensors()
        inp = self.interp.get_input_details()[0]
        out = self.interp.get_output_details()[0]
        if inp["dtype"] != np.float32:
            raise ValueError(f"不支持的模型输入类型 {inp['dtype']}，请使用 float32 版 TFLite")
        self.win = int(inp["shape"][1]) if len(inp["shape"]) >= 2 else WINDOW_SAMPLES
        self.class_count = int(out["shape"][-1])
        if snoring_index >= self.class_count:
            raise ValueError(f"Snoring 索引 {snoring_index} 超出类别数 {self.class_count}")
        self.snoring_index = snoring_index

        # 尝试扩 batch 提升吞吐；模型内部形状固定时回退为 batch=1 重建解释器
        self.batch = 1
        try:
            self.interp.resize_tensor_input(inp["index"], [64, self.win], strict=False)
            self.interp.allocate_tensors()
            self.batch = 64
        except Exception:
            self.interp = tflite.Interpreter(model_path=str(self._flat_path))
            self.interp.allocate_tensors()
        self.inp = self.interp.get_input_details()[0]
        self.out = self.interp.get_output_details()[0]

    def score(self, samples: np.ndarray, progress_cb=None) -> np.ndarray:
        """返回逐窗 Snoring 分数（长度 = 窗口数，窗口起点 t = i * 0.4875s）。

        progress_cb(done, total)：每处理一个批次回调一次（检查点/进度用）。
        """
        n = samples.size
        if n < self.win:
            return np.zeros(0, dtype=np.float32)
        n_win = 1 + (n - self.win) // HOP_SAMPLES
        scores = np.empty(n_win, dtype=np.float32)
        for s in range(0, n_win, self.batch):
            e = min(s + self.batch, n_win)
            if self.batch == 1:
                # 该模型输入为 1-D [15600]，逐窗喂
                inp = samples[s * HOP_SAMPLES : s * HOP_SAMPLES + self.win].astype(np.float32)
            else:
                inp = np.stack(
                    [samples[i * HOP_SAMPLES : i * HOP_SAMPLES + self.win] for i in range(s, e)]
                ).astype(np.float32)
            self.interp.set_tensor(self.inp["index"], inp)
            self.interp.invoke()
            out = self.interp.get_tensor(self.out["index"])  # [B, 521]
            scores[s:e] = out[:, self.snoring_index]
            if progress_cb is not None:
                progress_cb(e, n_win)
        return scores


def load_scorer(model_path: str, class_map_csv: str | None = None) -> YamnetScorer:
    """加载打分器；提供 class map 或模型内标签表时校验 Snoring 类别索引。"""
    idx = SNORING_CLASS_INDEX
    if class_map_csv and Path(class_map_csv).exists():
        idx = load_snoring_index(class_map_csv)
    else:
        from_zip = snoring_index_from_model_zip(Path(model_path))
        if from_zip is not None:
            idx = from_zip
    return YamnetScorer(model_path, snoring_index=idx)
