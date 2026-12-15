import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** 这个模块是不是被直接运行的（路径里有空格时不能直接比 URL） */
export const isMain = (metaUrl: string) =>
  !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(metaUrl));
