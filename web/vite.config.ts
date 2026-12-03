import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { rmSync, existsSync, readFileSync, writeFileSync, readdirSync } from "node:fs";

export default defineConfig(({ command }) => ({
  base: command === "build" ? "/snore-web/" : "/",
  plugins: [
    vue(),
    {
      name: "strip-dev-assets",
      closeBundle() {
        // 测试录音/临时资源不进 GitHub Pages 产物。
        rmSync("dist/test", { recursive: true, force: true });
      },
    },
    {
      name: "sw-version",
      closeBundle() {
        // 每次构建给 Service Worker 一个新版本号，并注入构建资源清单用于离线预缓存。
        const p = "dist/sw.js";
        if (!existsSync(p)) return;
        const assets = existsSync("dist/assets")
          ? readdirSync("dist/assets")
              // opus-ml 是 4MB 的 Opus ML 增强包，首屏和分析都不需要，不预缓存。
              .filter((f) => /\.(js|css)$/.test(f) && !f.startsWith("opus-ml"))
              .map((f) => `./assets/${f}`)
          : [];
        const urls = [
          "./",
          "./index.html",
          "./manifest.webmanifest",
          "./favicon.svg",
          "./icons/icon-192.png",
          "./icons/icon-512.png",
          ...assets,
        ];
        let src = readFileSync(p, "utf8");
        src = src.replace("__SW_PRECACHE__", JSON.stringify(urls)).replaceAll("__SW_VERSION__", String(Date.now()));
        writeFileSync(p, src);
      },
    },
    {
      // 生产构建注入 CSP；开发模式跳过，避免 Vite HMR 的 ws/内联脚本被拦截。
      name: "inject-csp",
      transformIndexHtml(html, ctx) {
        if (ctx.server) return html;
        const csp = [
          "default-src 'self'",
          // tfjs-tflite 内部用 eval 装载 Emscripten 模块，必须允许 unsafe-eval；
          // 站点仍是纯静态同源资源，不接受外部输入脚本。
          "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob:",
          "media-src 'self' blob:",
          "worker-src 'self' blob:",
          "connect-src 'self'",
          "font-src 'self' data:",
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'",
        ].join("; ");
        return html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`);
      },
    },
    {
      // tfjs-tflite 的 ESM 在模块求值时会用空 wasm 路径预加载 loader，
      // 造成错误的根路径请求和一条 “Unexpected token '<'” 控制台错误。
      // 该预加载实例实际未被使用（模型加载会按 setWasmPath 新建实例），
      // 因此构建/开发时直接去掉这一行；engine/tflite.ts 里还有一层兜底。
      name: "strip-tflite-eager-wasm-load",
      enforce: "pre",
      transform(code, id) {
        if (id.replace(/\\/g, "/").includes("@tensorflow/tfjs-tflite/dist/tf-tflite.fesm.js")) {
          return { code: code.replace(".load(!0);", ";"), map: null };
        }
        return null;
      },
    },
  ],
  optimizeDeps: {
    // tfjs-tflite 的包根 index.js 引用了发布包里缺失的 tflite_web_api_client.js；
    // 直接使用官方 dist/tf-tflite.fesm.js 单文件，并让 Vite 不要预打包这个包。
    exclude: ["@tensorflow/tfjs-tflite"],
  },
  server: {
    // 测试音频由 public/ 直接静态提供；不让 chokidar 监听，避免 Windows 上复制大文件时 EBUSY。
    watch: { ignored: ["**/public/test/**", "**/*.tmpdir/**", "**/*.tmp"] },
  },
  worker: { format: "es" },
  build: { outDir: "dist" },
}));
