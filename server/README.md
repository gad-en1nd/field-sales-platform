# 后端

Fastify 5 + Drizzle + PostgreSQL（16 及以上，不需要扩展），用 tsx 直接运行 TypeScript。启动步骤见根目录 README。

| 位置 | 内容 |
|---|---|
| `src/app.ts` | 请求处理链：来源校验、登录检查、错误处理 |
| `src/db/schema/` | 表结构：`org`（城市、账号、片区）、`store`（门店）、`ledger`（对账单）、`visit`（计划与拜访） |
| `drizzle/` | 迁移。`0001_rules.sql` 是手写的数据库规则：只追加、时间段不重叠、打码函数等 |
| `src/access/` | 权限：`policy.ts` 是纯判断，`actor.ts` 按选中的身份装出能看的范围 |
| `src/auth/` | 密码（scrypt）与会话（库里只存令牌哈希） |
| `src/routes/` | 接口，每个文件一块业务 |
| `src/ledger/` | 对账单流水线：读取、清洗、客户合并、画像与信号、门店标签。`lists.ts` 是人工名单，仓库里放的是虚构示例 |
| `src/monthly/` | 月度更新：采集门店、比对变更 |
| `src/media/` | 照片与录音：对象存储或本机目录 |
| `src/jobs/retention.ts` | 留存清理，每天跑一次 |
| `src/import/` | 命令行导入：城市、区县、门店、人员、对账单、匹配判定 |
| `test/` | 权限矩阵、数据库规则、接口、对账单导入 |

## 几条容易踩的约定

- **坐标**统一用 GCJ-02；浏览器给的 WGS-84 在前端换算。
- **开号挂在身份上**：`user_role` 挂销售档案，没有身份的档案就是“已建档、未开号”。
- **品牌组**按店名互为前缀连成一片，一家店同一时间只归一个组，人工结果优先。
- **对账单**同月同账套再导入会整月替换；信号只算最新一个月。
- **测试账号**在 `APP_ENV=production` 下不能登录。

对账单可用命令行导入：`npm run import:ledger -- "<目录>"`，目录下的 xlsx 一起清洗。文件名要带月份，列名见 `src/ledger/read.ts`，造表示例见 `test/ledger.test.ts`。
