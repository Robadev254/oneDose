import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { VitePWA } from "vite-plugin-pwa";

const rootDirectory = fileURLToPath(new URL("../../", import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, rootDirectory, ["API_PORT", "WEB_PORT"]);
  const proxy = { "/api": `http://127.0.0.1:${env.API_PORT || "3000"}` };

  return {
    envPrefix: [],
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: "prompt",
        manifest: {
          name: "OneDose Hospital Management",
          short_name: "OneDose",
          lang: "en-KE",
          start_url: "/",
          display: "standalone",
          theme_color: "#0A2540",
          background_color: "#F0F8F8",
          icons: [{ src: "/onedose-mark.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
        },
        workbox: {
          navigateFallbackDenylist: [/^\/api(?:\/|$)/, /^\/fhir(?:\/|$)/],
          globPatterns: ["**/*.{js,css,html,png,svg,woff2,webmanifest}"],
        },
      }),
    ],
    server: {
      host: "127.0.0.1",
      port: Number(env.WEB_PORT || 5173),
      strictPort: true,
      proxy,
    },
    preview: { host: "127.0.0.1", proxy },
  };
});
