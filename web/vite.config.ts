import { fileURLToPath, URL } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

// 开发时 /api 转给本机后端（server/，默认 127.0.0.1:3000）；正式环境由 Nginx 同域转发
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@shared": fileURLToPath(new URL("../shared", import.meta.url)),
    },
  },
  // 默认目标是 Safari 16；销售手机里还有 iOS 15，语法要降到 15（只降语法，新接口照样要自己判断）
  build: { target: ["es2020", "safari15", "ios15", "chrome100", "edge100", "firefox100"] },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: { "/api": { target: process.env.API_TARGET ?? "http://127.0.0.1:3000", changeOrigin: false } },
  },
});
