// Home screen install + offline. The service worker (public/sw.js, made at build time) keeps the
// game's files on the phone; this side registers it, makes sure everything the game loads later
// is fetched once while online, and offers the browser's "install" prompt.
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

export const offline = {
  /** files kept on the phone (0 = not yet) */
  kept: 0,
  /** the browser offered to install (Android Chrome); null on iPhone or once installed */
  installEvent: null as InstallEvent | null,
  installed: false,
  onChange: () => {},
};

const standalone = () =>
  matchMedia("(display-mode: fullscreen), (display-mode: standalone)").matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

export const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

export function initOffline() {
  offline.installed = standalone();
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // we show our own button
    offline.installEvent = e as InstallEvent;
    offline.onChange();
  });
  window.addEventListener("appinstalled", () => {
    offline.installed = true;
    offline.installEvent = null;
    offline.onChange();
  });
  if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (e.data?.type === "kept") {
      offline.kept = e.data.files;
      offline.onChange();
    }
  });
  navigator.serviceWorker.register("/sw.js").catch(() => {});
  // Once the page has settled: load the parts that normally load later (multiplayer), then hand the
  // service worker the list of everything loaded (fonts, scripts) so it all works offline next time.
  const keep = () =>
    setTimeout(async () => {
      await import("peerjs").catch(() => {});
      const reg = await navigator.serviceWorker.ready;
      const urls = performance.getEntriesByType("resource").map((r) => r.name);
      reg.active?.postMessage({ type: "keep", urls: [location.origin + "/", ...urls] });
    }, 3000);
  // React starts after the page's load event on fast connections, before it on slow ones
  if (document.readyState === "complete") keep();
  else window.addEventListener("load", keep, { once: true });
}

export async function install() {
  const e = offline.installEvent;
  if (!e) return false;
  await e.prompt();
  const { outcome } = await e.userChoice;
  offline.installEvent = null;
  if (outcome === "accepted") offline.installed = true;
  offline.onChange();
  return outcome === "accepted";
}
