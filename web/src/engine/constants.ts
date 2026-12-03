/** 与 Python 端保持一致的数值口径（见 docs/鼾声Web版-项目启动设计提示词.md §4）。 */

export const SAMPLE_RATE = 16000;
export const WINDOW_SAMPLES = 15600;
export const HOP_SAMPLES = 7800;
export const WINDOW_SEC = WINDOW_SAMPLES / SAMPLE_RATE;
export const HOP_SEC = HOP_SAMPLES / SAMPLE_RATE;

/** YAMNet 521 类里 Snoring 的索引（以 class map 为准，/m/01d3sd → 38）。 */
export const SNORING_CLASS_INDEX = 38;

/** 产品固定纯 YAMNet；融合权重仅为历史报告兼容保留。 */
export const W_YAMNET = 0.4;

export const MIN_DURATION_SEC = 10 * 60;
export const MAX_DURATION_SEC = 14 * 60 * 60;
export const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024;
