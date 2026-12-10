import type { MetadataRoute } from "next";

// Lets phones install the game to the home screen: it then opens full screen, without the browser bars,
// and (with the service worker in public/sw.js) works without internet for solo play.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "AFTERHOURS: Level Fun",
    short_name: "AFTERHOURS",
    description: "A walk-around AR survival game for phones. Collect coins, find the golden tickets, and don't get caught when the lights go out.",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "fullscreen",
    display_override: ["fullscreen", "standalone"],
    orientation: "portrait",
    background_color: "#0a0907",
    theme_color: "#0a0907",
    categories: ["games"],
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
