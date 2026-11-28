import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port: 5173,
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
