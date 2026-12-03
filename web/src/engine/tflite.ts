/**
 * tfjs-tflite 加载器垫片。
 *
 * @tensorflow/tfjs-tflite 0.0.1-alpha.10 的 ESM 文件在模块求值时会用空
 * wasm 路径调用 `EmscriptenModuleLoader.load(true)`，导致向站点根路径请求
 * `tflite_web_api_cc_simd.js`（开发环境 404、生产环境返回 index.html，
 * 控制台出现 "Unexpected token '<'" / ModuleFactory is not a function）。
 *
 * 在动态 import 之前接管 script.setAttribute，把这个空路径请求改写到
 * 自托管的 /wasm/ 目录。垫片只影响 tfjs-tflite 自己的 loader script，
 * 因此保留到页面生命周期结束。
 */

const BASE = import.meta.env.BASE_URL || "/";
const wasmLoaderUrl = new URL(`${BASE}wasm/tflite_web_api_cc_simd.js`, location.href).href;

let installed = false;
let tflitePromise: Promise<any> | null = null;

function installLoaderPatch(): void {
  if (installed) return;
  installed = true;
  const proto = HTMLScriptElement.prototype;
  const original = proto.setAttribute;
  proto.setAttribute = function patchedSetAttribute(this: HTMLScriptElement, name: string, value: string) {
    if (
      String(name).toLowerCase() === "src" &&
      this.id === "tflite_web_api_loader_script" &&
      typeof value === "string" &&
      !value.includes("/wasm/")
    ) {
      value = wasmLoaderUrl;
    }
    return original.call(this, name, value);
  };
}

export function loadTflite(): Promise<any> {
  if (!tflitePromise) {
    installLoaderPatch();
    tflitePromise = import("@tensorflow/tfjs-tflite/dist/tf-tflite.fesm.js") as Promise<any>;
  }
  return tflitePromise;
}
