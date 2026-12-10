// AFTERHOURS service worker: keeps the game on the phone so it opens and plays solo without internet.
// Generated into public/sw.js by scripts/build-worker.mjs (the version changes every build, which
// makes phones pick up the new game and drop the old files).
const VERSION = "__VERSION__";
const PRECACHE = __PRECACHE__; // the page plus every sound, texture and picture in public/
const APP = `ah-app-${VERSION}`;
const EXTRA = "ah-extra"; // the depth model's runtime files from the CDN: kept across versions

self.addEventListener("install", (e) => {
  e.waitUntil(
    (async () => {
      const c = await caches.open(APP);
      // the page, and every script and style it names
      try {
        const res = await fetch("/", { cache: "reload" });
        if (res.ok) {
          await c.put("/", res.clone());
          const html = await res.text();
          const own = [...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
          await Promise.allSettled([...new Set(own)].map((u) => c.add(u)));
        }
      } catch {
        /* offline during install: the page caches itself as it loads */
      }
      await Promise.allSettled(PRECACHE.map((u) => c.add(u)));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith("ah-app-") && k !== APP) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

// The page sends the list of everything it loaded (fonts, scripts loaded later): keep those too.
self.addEventListener("message", (e) => {
  const d = e.data || {};
  if (d.type !== "keep") return;
  e.waitUntil(
    (async () => {
      const c = await caches.open(APP);
      const want = (d.urls || []).filter((u) => {
        try {
          const url = new URL(u, self.location.origin);
          return url.origin === self.location.origin && !url.pathname.startsWith("/api/") && !url.search.includes("_rsc");
        } catch {
          return false;
        }
      });
      await Promise.allSettled(want.map(async (u) => (await c.match(u)) || c.add(u)));
      const n = (await c.keys()).length;
      e.source?.postMessage({ type: "kept", files: n });
    })(),
  );
});

const cacheFirst = async (req, name) => {
  const c = await caches.open(name);
  const hit = await c.match(req, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === "opaque") c.put(req, res.clone()).catch(() => {});
  return res;
};

const networkFirst = async (req, name, fallbackUrl) => {
  const c = await caches.open(name);
  try {
    const res = await fetch(req);
    if (res.ok) c.put(fallbackUrl || req, res.clone()).catch(() => {});
    return res;
  } catch (err) {
    const hit = (await c.match(fallbackUrl || req, { ignoreSearch: true })) || (await caches.match(fallbackUrl || req, { ignoreSearch: true }));
    if (hit) return hit;
    throw err;
  }
};

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    if (url.pathname.startsWith("/api/")) return; // multiplayer relay settings: live only
    if (req.mode === "navigate") return e.respondWith(networkFirst(req, APP, "/"));
    if (url.search.includes("_rsc")) return; // React data requests: live only
    if (url.pathname.startsWith("/_next/static/") || /\.(mp3|jpg|png|svg|woff2?|js|webmanifest)$/.test(url.pathname))
      return e.respondWith(cacheFirst(req, APP));
    return e.respondWith(networkFirst(req, APP));
  }
  // the depth model's runtime (.wasm, .mjs) from jsdelivr; the model itself is cached by Transformers.js
  if (url.hostname === "cdn.jsdelivr.net") return e.respondWith(cacheFirst(req, EXTRA));
});
