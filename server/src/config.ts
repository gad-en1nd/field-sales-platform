// 运行配置只从环境变量读；密钥不进仓库（服务器上放 /etc/fieldops，见 deploy/README）。

export type AppEnv = "dev" | "test" | "production";

const env = (process.env.APP_ENV ?? "dev") as AppEnv;
if (!["dev", "test", "production"].includes(env)) throw new Error(`APP_ENV 只能是 dev / test / production，现在是 ${env}`);
const port = Number(process.env.PORT ?? 3000);
const devOrigins = ["http://localhost:5173", "http://127.0.0.1:5173", `http://localhost:${port}`, `http://127.0.0.1:${port}`];

/** 开关型环境变量：没设就用默认值；1 / true 为开，其余为关 */
const flag = (v: string | undefined, dflt: boolean) => (v === undefined || v === "" ? dflt : v === "1" || v === "true");

export const config = {
  env,
  databaseUrl: process.env.DATABASE_URL ?? "postgres://fieldops@127.0.0.1:5432/fieldops_dev",
  port,
  host: process.env.HOST ?? "127.0.0.1",
  publicOrigins: process.env.PUBLIC_ORIGINS?.split(",").map((origin) => origin.trim()).filter(Boolean)
    ?? (env === "dev" ? devOrigins : []),
  /** 测试账号（is_test）能不能登录。默认只在非正式环境能；
   *  测试环境对公网开放时设 ALLOW_TEST_ACCOUNTS=0（共用密码不能对公网） */
  allowTestAccounts: flag(process.env.ALLOW_TEST_ACCOUNTS, env !== "production"),
  /** cookie 带 Secure：服务器上 test / app 都只走 HTTPS，由 env 文件 COOKIE_SECURE=1 打开；本机开发是 http，默认关 */
  secureCookie: flag(process.env.COOKIE_SECURE, env === "production"),
};
