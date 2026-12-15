# 架构说明

独立开发的系统，不依赖任何现有业务系统，也没有对接单点登录、ERP 或财务接口。与业务数据唯一的联系是手工导入的对账单 Excel。外部依赖有三项：对象存储（照片、录音）、高德 Web 服务（门店搜索与采集，由服务端调用）、高德地图瓦片（前端底图）。

## 技术栈

| 层 | 技术 |
|---|---|
| 后端 | Node.js ≥ 22、TypeScript、Fastify 5、zod 4，用 tsx 直接运行，没有编译产物 |
| 数据库 | PostgreSQL ≥ 16，Drizzle 管表结构与迁移，共 49 张表，不装扩展 |
| 前端 | Vue 3、Vue Router、Vite、TypeScript、Leaflet；没有用组件库，样式在 `web/src/styles/` |
| 媒体 | ffmpeg 转录音，SheetJS 读 Excel |
| 测试 | vitest |

定位、相机、录音和离线存储都走 `web/src/adapters/`，以后移植小程序时另写一套适配即可。

## 用户体系

- 登录用手机号 + 密码，没有短信，也没有自助注册。密码用 scrypt 加盐哈希，至少 8 位且同时有字母和数字；连续输错（`login_max_failures`）会锁定一段时间（`login_lock_minutes`），都可在设置里改。
- 服务端会话：令牌放 HttpOnly Cookie（HTTPS 下为 `__Host-fo_session`），库里只存 SHA-256，有效期按 `session_days`，可单独或全部作废。
- 账号和身份分开：`app_user` 是人，`user_role` 是身份。一个账号可以有多个身份，登录后选一个再用。销售身份挂在销售档案 `salesperson` 上，离职后保留历史。

## 权限体系

规则在 `server/src/access/policy.ts`，测试逐格覆盖。原则是能看的范围宽，能改的范围窄。

| 角色 | 范围 | 主要能做的事 |
|---|---|---|
| 销售 `sales` | 自己负责的区县 | 看本城门店；在自己片区打卡、录音、填清单；排自己的计划；联系方式只看自己片区的 |
| 城市运营 `city_ops` | 所在城市 | 排计划、复核打卡、指派片区、月度更新、客户与门店匹配、管本城销售账号 |
| 总部 `hq_admin` | 所有已上线城市 | 以上全部，加上清单模板、阈值、泳道规则和所有账号 |

片区归属 `district_owner` 带生效时间段，交接后自动切换。

数据库层另有一道保险（`server/drizzle/0001_rules.sql`）：打卡、修改记录、日志、交接等只能追加；打卡的时间和位置写入后不能改；同一片区的负责时间段不能重叠。改动写进 `audit_log`。

## 接口逻辑

REST + JSON，全部在 `/api/` 下，前后端同源，靠 Cookie 认人。

| 前缀 | 用途 |
|---|---|
| `/api/auth`、`/api/me` | 登录、选身份、改密码 |
| `/api/cities`、`/api/districts`、`/api/stores` | 公共查询 |
| `/api/sales/*` | 销售端：今日计划、打卡、录音、上报 |
| `/api/ops/*` | 运营端：计划、复核、片区、月度更新、数据 |
| `/api/admin/*` | 账号与设置 |
| `/api/media/*` | 照片、录音 |

每个请求依次经过：

1. 写请求校验 `Origin` 必须在 `PUBLIC_ORIGINS` 里，防跨站伪造。
2. 认人：没登录回 401，没选身份回 403 `role_required`。
3. 入参用 zod 校验，失败回 400，格式为 `{error, message, fields}`。
4. 按 `policy.ts` 判权限，不够回 403。
5. 出错只回请求编号，日志去掉 SQL 参数、手机号打码。

**照片**由手机先拿限时签名地址，再直传对象存储。**录音**分块传到后端，收齐后拼接、转成 m4a 再存。

**离线**：打卡和录音先进浏览器 IndexedDB 里的发件箱，有网后按顺序补传，服务端按客户端生成的 ID 去重。

## 定时任务

- 留存清理：照片、录音按 `media_retention_days` 到期删除，每天一次（`server/src/jobs/retention.ts`）。
- 数据库备份：加密后离机保存，模板见 `deploy/`。
