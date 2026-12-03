/**
 * 浏览器 YAMNet 打分器（tfjs-tflite，自托管 WASM / 模型）。
 * 模型输入是原始波形 [15600]（0.975s @16k），mel 前端在模型内部。
 */
import * as tf from "@tensorflow/tfjs-core";
import "@tensorflow/tfjs-backend-cpu";
import { loadTflite } from "./tflite";
import { SNORING_CLASS_INDEX, WINDOW_SAMPLES } from "./constants";

const BASE = import.meta.env.BASE_URL || "/";

export class YamnetScorer {
  private model: any = null;
  private ready = false;

  async init(onProgress?: (pct: number) => void): Promise<void> {
    if (this.ready) return;
    const tflite = await loadTflite();
    tflite.setWasmPath(`${BASE}wasm/`);
    await tf.setBackend("cpu");
    await tf.ready();
    onProgress?.(10);
    const res = await fetch(`${BASE}models/yamnet.tflite`);
    if (!res.ok) throw new Error(`模型加载失败（HTTP ${res.status}）`);
    const buf = await res.arrayBuffer();
    onProgress?.(60);
    this.model = await tflite.loadTFLiteModel(buf, { numThreads: 1 });
    onProgress?.(100);
    this.ready = true;
  }

  get loaded(): boolean {
    return this.ready;
  }

  /** 返回 521 类分数。调用方负责按 7800 样本步进切窗。 */
  scoreWindow(samples: Float32Array): Float32Array {
    if (!this.model) throw new Error("YAMNet 模型未初始化");
    const input = samples.length === WINDOW_SAMPLES ? samples : fitWindow(samples);
    let x: tf.Tensor | null = null;
    let y: tf.Tensor | null = null;
    try {
      x = tf.tensor1d(input);
      y = this.model.predict(x) as tf.Tensor;
      const data = y.dataSync();
      const out = new Float32Array(data.length);
      out.set(data);
      return out;
    } finally {
      x?.dispose();
      y?.dispose();
    }
  }

  snoringScore(samples: Float32Array): number {
    return this.scoreWindow(samples)[SNORING_CLASS_INDEX] ?? 0;
  }
}

function fitWindow(samples: Float32Array): Float32Array {
  const out = new Float32Array(WINDOW_SAMPLES);
  out.set(samples.subarray(0, Math.min(samples.length, WINDOW_SAMPLES)));
  return out;
}
