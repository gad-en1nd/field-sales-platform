import { fileURLToPath } from "node:url";

/** 仓库根目录（server/ 的上一级）；原始数据在 data/ 下 */
export const REPO = fileURLToPath(new URL("../../../", import.meta.url));
export const dataPath = (...p: string[]) => [REPO.replace(/\/$/, ""), "data", ...p].join("/");

/** 时间戳 → 上海时区的 'YYYY-MM-DD' */
export const shanghaiDate = (d: Date) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(d);

export function chunks<T>(xs: T[], n = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}
