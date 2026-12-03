import type { MetadataRoute } from "next";
import { THEME_BG } from "@/lib/theme";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Starlink Stats",
    short_name: "Starlink",
    description: "Live 3D Starlink constellation globe and public figures with sources.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    launch_handler: {
      client_mode: "navigate-existing",
    },
    lang: "en-GB",
    dir: "ltr",
    orientation: "any",
    background_color: THEME_BG.light,
    theme_color: THEME_BG.light,
    categories: ["utilities"],
    icons: [
      {
        src: "/icon/192",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon/512",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon/192",
        sizes: "192x192",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/icon/512",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
