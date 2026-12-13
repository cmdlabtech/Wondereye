import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type HtmlTagDescriptor, type Plugin } from "vite";
import { EARTH_HD_MEDIA, EARTH_SD_MEDIA } from "./src/lib/earth-texture";

function preloadGlobeEngine(): Plugin {
  return {
    name: "preload-globe-engine",
    apply: "build",
    transformIndexHtml(_html, ctx) {
      if (!ctx.bundle) return [];
      const tags: HtmlTagDescriptor[] = [];
      for (const [file, chunk] of Object.entries(ctx.bundle)) {
        // Preload the hashed globe texture in the same CORS mode three.js's
        // TextureLoader uses ("anonymous"), so preload and texture share one fetch.
        // Each tier carries a media query matching the engine's choice, so only
        // one of the two is ever downloaded (phones never fetch the 8K file).
        const earth = chunk.type === "asset" ? /earth-blue-marble-(8k|4k)-[\w-]+\.webp$/.exec(file) : null;
        if (earth) {
          tags.push({
            tag: "link",
            attrs: {
              rel: "preload",
              as: "image",
              type: "image/webp",
              href: "/" + file,
              crossorigin: "anonymous",
              media: earth[1] === "8k" ? EARTH_HD_MEDIA : EARTH_SD_MEDIA,
            },
            injectTo: "head",
          });
          continue;
        }
        if (chunk.type !== "chunk") continue;
        if (!file.includes("globe-engine")) continue;
        tags.push({
          tag: "link",
          attrs: {
            rel: "modulepreload",
            crossorigin: "",
            href: `/${file}`,
          },
          injectTo: "head",
        });
      }
      return tags;
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), preloadGlobeEngine()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  server: {
    port: 5174,
  },
  optimizeDeps: {
    include: ["three", "three/addons/controls/OrbitControls.js"],
  },
});
