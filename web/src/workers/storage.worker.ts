/// <reference lib="webworker" />
/** 在独立 Worker 里调用 navigator.storage.estimate()。
 *
 * 经验上在超大 OPFS 文件（14h 的 1.6GB 临时 PCM）存在时，主线程调用
 * estimate() 可能长时间阻塞；放到 Worker + 超时兜底，避免历史页/启动页卡住。
 */
self.onmessage = async () => {
  try {
    const e = await navigator.storage.estimate();
    (self as unknown as Worker).postMessage({ usage: e.usage ?? 0, quota: e.quota ?? 0 });
  } catch {
    (self as unknown as Worker).postMessage({ usage: 0, quota: 0 });
  }
};
