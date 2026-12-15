import { buildApp } from "./app.ts";
import { config } from "./config.ts";
import { createDb } from "./db/client.ts";

// 只听本机（服务器上由 Nginx 转发）
const { db } = createDb();
const app = buildApp(db);
await app.listen({ port: config.port, host: config.host });
console.log(`fieldops-server ${config.env} 在 http://${config.host}:${config.port}`);
