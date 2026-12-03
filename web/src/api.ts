/** 兼容原有页面 import：浏览器版直接复用 local/api。 */
export { api, isAuthError } from "./local/api";
export const subscribeProgress = (
  _jobId: string,
  _onMsg: (d: Record<string, unknown>) => void
): (() => void) => {
  // 浏览器版本用 IndexedDB 轮询进度，不再需要 SSE。
  return () => {};
};
