// UI 冒烟检查（真实浏览器 Chrome/Edge headless + CDP），不需要 Puppeteer 依赖。
// 覆盖：
//   1) 首页/说明页 <details> 是否出现 “open 属性 ↔ toggle 事件” 死循环（页面高频闪烁）；
//   2) 报告页两个图表是否真的画出了内容（像素级），点击“回听”后 <audio> 是否真的加载了片段；
//   3) 整个过程有没有 JS 异常 / console error。
// 用法：node scripts/ui_check.mjs [baseUrl] [jobId]
//   不传 jobId 时从 /api/history 自动挑一个“已完成且有事件”的任务；没有就跳过报告页检查。
// 退出码：0 = 通过；1 = 检查不通过；2 = 环境不可用。
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = (process.argv[2] || "http://127.0.0.1:8000").replace(/\/$/, "");
const jobIdArg = process.argv[3] || "";
const LOOP_WINDOW_MS = 2000;
const failures = [];

const browserPath = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean).find((p) => existsSync(p));
if (!browserPath) {
  console.error("未找到 Chrome/Edge，可用 CHROME_PATH 指定");
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = 9333 + Math.floor(Math.random() * 300);
const profile = mkdtempSync(join(tmpdir(), "snore-ui-check-"));
const proc = spawn(
  browserPath,
  [
    "--headless=new",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--autoplay-policy=no-user-gesture-required",
    "--window-size=1400,1000",
    "about:blank",
  ],
  { stdio: "ignore" }
);

async function devtoolsReady() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (r.ok) {
        const page = (await r.json()).find((t) => t.type === "page");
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
    const events = [];
    let seq = 0;
    ws.addEventListener("open", () => resolve({ ws, send, events }));
    ws.addEventListener("error", reject);
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      } else if (msg.method) {
        events.push(msg);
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

const MEASURE_LOOP = `(() => new Promise((resolve) => {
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
  }, ${LOOP_WINDOW_MS});
}))()`;

const MEASURE_CHARTS = `[...document.querySelectorAll('.chart')].map((d) => {
  const c = d.querySelector('canvas');
  if (!c) return { hasCanvas: false };
  const img = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let blue = 0;
  for (let i = 0; i < img.length; i += 4) {
    if (img[i + 3] < 8) continue;
    if (img[i + 2] > 140 && img[i + 2] > img[i] + 40) blue++;
  }
  return { hasCanvas: true, w: c.width, h: c.height, blue };
})`;

function note(ok, label, extra = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${extra ? "  " + extra : ""}`);
  if (!ok) failures.push(label);
}

async function pickDoneJob() {
  if (jobIdArg) return jobIdArg;
  try {
    const r = await fetch(`${base}/api/history`);
    if (!r.ok) return "";
    const data = await r.json();
    const job = (data.jobs || []).find((j) => j.status === "done" && (j.event_count || 0) > 0);
    return job ? job.id : "";
  } catch {
    return "";
  }
}

let exitCode = 0;
try {
  const { ws, send, events } = await connect(await devtoolsReady());
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });

  async function evaluate(expression, awaitPromise = false) {
    const r = await send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }

  async function open(path, wait = 2200) {
    events.length = 0;
    await send("Page.navigate", { url: base + path });
    await sleep(wait);
  }

  function failOnPageErrors(label) {
    const errs = events
      .filter((e) => e.method === "Runtime.exceptionThrown")
      .map((e) => e.params.exceptionDetails.exception?.description ?? e.params.exceptionDetails.text);
    const consoleErrs = events
      .filter((e) => e.method === "Runtime.consoleAPICalled" && e.params.type === "error")
      .map((e) => e.params.args.map((a) => a.value ?? a.description ?? a.type).join(" "));
    const logErrs = events
      .filter((e) => e.method === "Log.entryAdded" && e.params.entry.level === "error")
      .map((e) => e.params.entry.text);
    const all = [...errs, ...consoleErrs, ...logErrs];
    note(all.length === 0, `${label} 无 JS 报错`, all.length ? JSON.stringify(all.slice(0, 2)) : "");
  }

  // ---------- 1. 首页 / 说明页：折叠面板不能自己抖动 ----------
  await open("/");
  let v = await evaluate(MEASURE_LOOP, true);
  note(v.toggles === 0 && v.mutations === 0, "/ 无折叠抖动", `<details>=${v.details} toggle=${v.toggles}`);
  note(v.appChildren > 0 && v.text.includes("录音准备好了吗"), "/ 渲染正常");
  note(v.details === 1 && v.start[0] === true, "/ 录音指引初始为展开");
  failOnPageErrors("/");

  await evaluate(`document.querySelector('details summary').click()`);
  await sleep(150);
  v = await evaluate(MEASURE_LOOP, true);
  note(v.toggles === 0 && v.mutations === 0 && v.end[0] === false, "/ 点击后收起且无抖动");

  await open("/");
  v = await evaluate(MEASURE_LOOP, true);
  note(v.end[0] === false, "/ 刷新后保留收起状态");
  await evaluate(`document.querySelector('details summary').click()`);
  await sleep(200);

  await open("/about");
  v = await evaluate(MEASURE_LOOP, true);
  note(v.toggles === 0 && v.mutations === 0, "/about 无折叠抖动", `<details>=${v.details} toggle=${v.toggles}`);
  note(v.appChildren > 0 && v.text.includes("说明与帮助"), "/about 渲染正常");
  await evaluate(`document.querySelector('details summary').click()`);
  await sleep(150);
  v = await evaluate(MEASURE_LOOP, true);
  note(v.toggles === 0 && v.mutations === 0 && v.end[0] === true, "/about 展开配置面板且无抖动");
  failOnPageErrors("/about");

  // ---------- 2. 报告页：图表真的画出来了 + 回听真的加载了音频 ----------
  const jobId = await pickDoneJob();
  if (!jobId) {
    console.log("skip 报告页检查：没有“已完成且有事件”的任务（可手动传 jobId）");
  } else {
    await open(`/jobs/${jobId}/report`, 5000);
    const text = await evaluate(`(document.body.innerText || '')`);
    note(text.includes("疑似鼾声") && text.includes("整夜时间轴"), "报告页渲染正常");

    const charts = await evaluate(MEASURE_CHARTS, true);
    note(charts.length === 2, `报告页有 2 个图表容器`, JSON.stringify(charts));
    note(charts[0]?.hasCanvas && charts[0].blue > 300, "整夜时间轴已绘制事件色块", `bluePx=${charts[0]?.blue}`);
    note(charts[1]?.hasCanvas && charts[1].blue > 300, "分布图已绘制柱状图", `bluePx=${charts[1]?.blue}`);

    const clicked = await evaluate(`(() => {
      const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '回听');
      if (!b) return false;
      b.click();
      return true;
    })()`);
    note(clicked, "事件列表有可回听按钮");
    if (clicked) {
      await sleep(1500);
      const audio = await evaluate(`(() => {
        const a = document.querySelector('audio');
        if (!a) return { missing: true };
        return { src: a.src, currentSrc: a.currentSrc, readyState: a.readyState, error: a.error && a.error.code };
      })()`);
      note(!audio.missing && String(audio.src).includes("/clips/"), "点击回听后 audio.src 已设置", JSON.stringify(audio));
      note(audio.readyState >= 2 && !audio.error, "音频数据可播放", `readyState=${audio.readyState}`);
    }
    failOnPageErrors("报告页");
  }

  ws.close();
} catch (e) {
  console.error("检查异常：", e.message);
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
