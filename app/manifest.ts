import type { MetadataRoute } from "next";

// The web app manifest (WEB-CALL phase 4): lets the site be added to a phone's Home Screen and
// opened as an app. On iPhone and iPad that is the only way a website can get notifications,
// so calls in the browser need it there (operator repo docs/WEB_CALLING_PLAN.md section 3).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "The Operator",
    short_name: "Operator",
    description: "Voice-first calling",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#0a66d2",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
