// UI 回归检查：用真实浏览器（Chrome/Edge headless + CDP）打开页面，检查两件事：
// 1) <details> 是否出现“open 属性 ↔ toggle 事件”死循环（表现为页面高频闪烁）；
// 2) 页面是否正常渲染（#app 有内容、关键文案存在），并验证点击折叠/展开仍然可用。
// 用法：node scripts/ui_toggle_check.mjs [baseUrl]，默认 http://127.0.0.1:8000
// 退出码：0 = 通过；1 = 检查不通过；2 = 环境不可用。
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = (process.argv[2] || "http://127.0.0.1:8000").replace(/\/$/, "");
const WINDOW_MS = 2000;

const candidates = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean);
const browser = candidates.find((p) => existsSync(p));
if (!browser) {
  console.error("未找到 Chrome/Edge，可用 CHROME_PATH 指定");
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = 9333 + Math.floor(Math.random() * 300);
const profile = mkdtempSync(join(tmpdir(), "snore-ui-check-"));
const proc = spawn(
  browser,
  ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-gpu", "about:blank"],
  { stdio: "ignore" }
);

async function devtoolsReady() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (r.ok) {
        const list = await r.json();
        const page = list.find((t) => t.type === "page");
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {
      /* not ready */
    }
    await sleep(100);
  }
  throw new Error("浏览器调试端口未就绪");
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const pending = new Map();
    let seq = 0;
    ws.addEventListener("open", () => resolve({ ws, send }));
    ws.addEventListener("error", reject);
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(JSON.stringify(msg.error)));
        else res(msg.result);
      }
    });
    function send(method, params = {}) {
      const id = ++seq;
      return new Promise((res, rej) => {
        pending.set(id, { res, rej });
        ws.send(JSON.stringify({ id, method, params }));
      });
    }
  });
}

const failures = [];
try {
  const wsUrl = await devtoolsReady();
  const { ws, send } = await connect(wsUrl);
  await send("Page.enable");
  await send("Runtime.enable");

  async function evaluate(expression, awaitPromise = false) {
    const r = await send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description ?? ""));
    return r.result.value;
  }

  async function open(path) {
    await send("Page.navigate", { url: base + path });
    await sleep(2200);
  }

  // 统计一段时间内 details 的 toggle 事件 / open 属性变化；同时确认页面渲染完成。
  async function measure() {
    return evaluate(`(() => new Promise((resolve) => {
      const ds = [...document.querySelectorAll('details')];
      const app = document.querySelector('#app');
      let toggles = 0;
      let mutations = 0;
      ds.forEach((d) => d.addEventListener('toggle', () => { toggles += 1; }));
      const obs = new MutationObserver((ms) => { mutations += ms.length; });
      ds.forEach((d) => obs.observe(d, { attributes: true, attributeFilter: ['open'] }));
      const start = ds.map((d) => d.open);
      setTimeout(() => {
        obs.disconnect();
        resolve({
          path: location.pathname,
          details: ds.length,
          toggles,
          mutations,
          start,
          end: ds.map((d) => d.open),
          appChildren: app ? app.children.length : 0,
          text: (document.body.innerText || '').slice(0, 400),
        });
      }, ${WINDOW_MS});
    }))()`, true);
  }

  function report(label, v, extra = "") {
    const ok = v.toggles === 0 && v.mutations === 0;
    console.log(`${ok ? "ok  " : "FAIL"} ${label}  <details>=${v.details} toggle=${v.toggles} open变更=${v.mutations} 开→合=${JSON.stringify(v.start)}→${JSON.stringify(v.end)}${extra}`);
    if (!ok) failures.push(label + " 存在 toggle/open 抖动");
  }

  // 首页：折叠面板默认展开，且不能自己抖动
  await open("/");
  let v = await measure();
  report("/", v);
  if (v.appChildren === 0) failures.push("/ 页面未渲染（#app 为空）");
  if (!v.text.includes("录音准备好了吗")) failures.push("/ 缺少首页文案");
  if (v.details !== 1 || v.start[0] !== true) failures.push("/ 录音指引初始应为展开");

  // 点一次 summary 应正常收起，之后仍不能抖动
  await evaluate(`document.querySelector('details summary').click()`);
  await sleep(120);
  v = await measure();
  report("/ 点击收起后", v, ` 当前open=${JSON.stringify(v.end)}`);
  if (v.end[0] !== false) failures.push("/ 点击 summary 后未收起");

  // 刷新后应记住收起状态（localStorage 持久化）
  await open("/");
  v = await measure();
  report("/ 刷新后", v, ` 当前open=${JSON.stringify(v.end)}`);
  if (v.end[0] !== false) failures.push("/ 刷新后未恢复收起状态");

  // 恢复默认展开，避免影响后续手工测试
  await evaluate(`document.querySelector('details summary').click()`);
  await sleep(200);

  // 说明页：配置面板默认收起；点开也不能抖动
  await open("/about");
  v = await measure();
  report("/about", v);
  if (v.appChildren === 0) failures.push("/about 页面未渲染（#app 为空）");
  if (!v.text.includes("说明与帮助")) failures.push("/about 缺少文案");
  if (v.details !== 1 || v.start[0] !== false) failures.push("/about 配置面板初始应为收起");

  await evaluate(`document.querySelector('details summary').click()`);
  await sleep(120);
  v = await measure();
  report("/about 展开展开配置后", v, ` 当前open=${JSON.stringify(v.end)}`);
  if (v.end[0] !== true) failures.push("/about 点击 summary 后未展开");

  ws.close();
} catch (e) {
  console.error("检查失败：", e.message);
  failures.push("检查异常：" + e.message);
} finally {
  proc.kill();
  await sleep(300);
}

if (failures.length) {
  console.error("\n未通过：\n- " + failures.join("\n- "));
  process.exit(1);
}
console.log("\n全部通过");
process.exit(0);
