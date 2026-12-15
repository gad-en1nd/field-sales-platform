// 生成自包含的浏览器自查页。打开打印的 HTML 路径即可运行，无需启动服务。
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { build } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const result = await build({
  root,
  configFile: false,
  logLevel: "error",
  resolve: { alias: [
    { find: /^@\/router$/, replacement: "virtual:offline-check-router" },
    { find: "@", replacement: join(root, "src") },
  ] },
  plugins: [vue(), {
    name: "offline-check-router",
    resolveId(id) { return id === "virtual:offline-check-router" ? `\0${id}` : undefined; },
    load(id) {
      if (id === "\0virtual:offline-check-router") {
        return "export const router = { replace: async (path) => { globalThis.testRoute = path; } };";
      }
    },
  }],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    write: false,
    minify: false,
    lib: { entry: join(root, "scripts/verify-offline-browser.js"), name: "VerifyOffline", formats: ["iife"] },
  },
});
const bundle = result.flatMap((r) => r.output).find((o) => o.type === "chunk");
if (!bundle) throw new Error("无法生成自查脚本");
const folder = await mkdtemp(join(tmpdir(), "fieldops-offline-check-"));
const path = join(folder, "check.html");
await writeFile(path, `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<title>销售离线自查</title><h1>销售离线自查</h1><pre id="result">正在运行</pre>
<script>${bundle.code.replace(/<\/script/gi, "<\\/script")}</script></html>`);
console.log(path);
