/* 同源静态资源缓存；不上传任何数据。
 * 版本与预缓存清单由 vite.config.ts 在构建时替换；部署新版本后
 * Service Worker 会自动更新并清理旧缓存。
 */
const VERSION = "__SW_VERSION__";
const CACHE = `snore-local-${VERSION}`;
const CORE = ["./", "./index.html", "./manifest.webmanifest", "./favicon.svg", "./icons/icon-192.png", "./icons/icon-512.png"];
/** 构建产物（JS/CSS）清单，由构建时注入；保证首次访问后离线也能打开应用壳。 */
const PRECACHE = __SW_PRECACHE__;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => Promise.all([...new Set([...CORE, ...PRECACHE])].map((url) => cache.add(url).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function cacheFirst(cache, req) {
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res && res.ok) cache.put(req, res.clone());
  return res;
}

async function networkFirst(cache, req, fallbackUrl) {
  try {
    const res = await fetch(req);
    if (res && res.ok) cache.put(req, res.clone());
    return res;
  } catch (e) {
    const hit = (await cache.match(req)) || (await cache.match(fallbackUrl));
    if (hit) return hit;
    throw e;
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.open(CACHE).then((cache) => {
      if (req.mode === "navigate") return networkFirst(cache, req, "./index.html");
      return cacheFirst(cache, req);
    })
  );
});
