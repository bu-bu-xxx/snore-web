/** 把浏览器抛出的底层错误转成用户能看懂的中文提示。 */

export function isAbortError(e: unknown): boolean {
  const name = e instanceof Error ? e.name : "";
  const msg = e instanceof Error ? e.message : String(e ?? "");
  return name === "AbortError" || /abort/i.test(msg);
}

export function describeError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e ?? "未知错误");
  const name = e instanceof Error ? e.name : "";
  if (name === "QuotaExceededError" || /quota|storage quota|存储配额|exceed/i.test(msg)) {
    return "浏览器存储空间不足（14 小时录音的临时数据约 1.6GB），请删除旧记录或清理站点数据后重试";
  }
  if (name === "NotAllowedError" || /not allowed|permission/i.test(msg)) {
    return "浏览器拒绝了该操作，请检查站点权限";
  }
  if (/File System|OPFS|file system/i.test(msg)) {
    return "本地文件存储读写失败，请刷新页面后重试";
  }
  return msg;
}
