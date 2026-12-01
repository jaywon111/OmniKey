import { fileURLToPath } from "node:url";
import { defineConfig, searchForWorkspaceRoot } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port: 5173,
    fs: { allow: [searchForWorkspaceRoot(new URL('.', import.meta.url).pathname), fileURLToPath(new URL('../deployments-v1.json', import.meta.url))] },
    proxy: {
      "/rpc/base": {
        target: "https://sepolia.base.org",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/rpc\/base/, "") || "/",
      },
      "/rpc/lasna": {
        target: "https://lasna-rpc.rnk.dev",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/rpc\/lasna/, "") || "/",
      },
    },
  },
});
