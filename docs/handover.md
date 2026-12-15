# 迁移与交接

## 这个版本和线上版本的差别

功能与线上相同，以下内容做过替换：

| 内容 | 处理 |
|---|---|
| 城市、区县、区划代码、门店、人员、品牌 | 换成虚构的。门店和区界由 `scripts/make-demo-data.mjs` 生成 |
| 对账单人工名单 `server/src/ledger/lists.ts` | 换成虚构示例，真实文件私下移交后直接覆盖 |
| 对账单文件格式 `server/src/ledger/format.ts`（表头位置、列名、汇总行和内部抵账的写法） | 另外设计的演示格式，读不了线上账单。真实格式私下移交后直接覆盖这个文件；从线上恢复的库里，结算方式存的是原写法，`OFFSET_PAY` 要一起改回 |
| 全国连锁名单 `server/src/domain/storeRules.ts` 的 `CHAIN` | 换成几个大众品牌作示例，完整名单私下移交 |
| 月用奶分档（`settings.ts` 的 `milk_box_tiers`，以及 `shared/checkin.ts`、`shared/tags.ts`、`LocalView.vue` 里的选项文字） | 换成演示分档 5 / 10 / 20 箱。接真实数据前按私下移交的分档四处一起改，否则库里已存的选项文字对不上 |
| 账本信号阈值（`settings.ts` 的 `stable_days`、`warn_*`、`drop_ratio`、`boost_*`）与客户矩阵的分界（`routes/data.ts` 的 `MILK_ONLY_PCT`、`CustomerMatrix.vue` 的 `LINE`） | 换成演示值。阈值存在库里、后台可改，从线上恢复的库以库里的为准；客户矩阵的分界要在代码里改两处 |
| 跟进周期（`server/src/domain/checkin.ts` 与 `shared/checkin.ts` 的 `FOLLOW`，两处一起改）、排计划分界（`domain/plan.ts` 的 `FRESH_GAP_DAYS`、`NEW_STORE_MONTHS`、`FOLLOW_LOOKBACK_DAYS`）、财务走势阈值（`routes/data.ts` 的 `TREND`）、账本统计期与判断所需月数（`routes/data.ts` 的 `WINDOW`，`ledger/flow.ts` 的 `STREAK_MONTHS`，`ledger/profile.ts` 的 `DROP_MIN_MONTHS`）、新开门店天数（`routes/data.ts`、`shared/tags.ts`） | 换成演示值，写在代码里，接真实数据前按私下移交的值改 |
| 默认名额、默认冷却天数、“曾经合作”天数（`settings.ts` 的 `day_quota`、`cooldown_days`、`lapsed_days`） | 换成演示值。存在库里、后台可改，从线上恢复的库以库里的为准 |
| 打卡复核（`settings.ts` 的 `checkin_radius_m`、`accuracy_max_m`、`trip_*`、`photo_gap_min`、`late_upload_hours`、`review_auto_days`；`domain/checkin.ts` 的时间界限与 `SIMILAR_STORE_M`） | 换成演示值。`settings.ts` 里的存在库里、后台可改，从线上恢复的库以库里的为准；`domain/checkin.ts` 的按私下移交的值改 |
| 资料留存与登录（`settings.ts` 的 `media_retention_days`、`contact_purge_years`、`login_*`、`session_days`，以及 `drizzle/0001_rules.sql` 里保留天数的兜底值） | 换成演示值，不代表线上的留存期限。实际期限私下移交，从线上恢复的库以库里的为准 |
| 月度更新（`monthly/compare.ts` 的 `NEAR`、`OFFLINE_AFTER`（门店下线判定次数），`monthly/run.ts` 的 `FUZZY_MIN` 等相似度界限，以及 `run.ts`、`routes/monthly.ts` 里的回看天数） | 换成演示值，写在代码里 |
| 门店下线原因的写法 | 改成“连续搜不到”，不再写次数。从线上恢复的库里是旧写法，见下文第 3 步 |
| 下周草稿生成日（`domain/week.ts` 的 `DRAFT_OPEN_DAY`）、每天名额上限（`QUOTA_MAX`，在 `domain/settings.ts` 与 `shared/checkin.ts` 各一份）、拜访新鲜度分档（`LocalView.vue` 的 `FRESH`） | 换成演示值，写在代码里 |
| 迁移快照标识（`drizzle/meta/*_snapshot.json` 的 `id`、`prevId`） | 重新生成，前后引用保持连续；只影响 `drizzle-kit generate`，不影响已有数据库 |
| 产品名、Cookie 名、浏览器本地存储名、数据库名 | 换成通用名。若从线上环境迁移，见下文第 3 步 |
| 图标 | 换成通用图标 |
| 部署脚本 | 换成不含主机、域名的通用模板 |
| 提交历史 | 不含，原历史里有业务数据 |
| 迁移日志 `drizzle/meta/_journal.json` 的时间 | 换成占位时间，都早于线上值；从线上恢复的库不会重跑已有迁移 |

没有替换的只有通用技术上限：文件大小、录音时长与分块、并发数、分页、请求频率、重试次数。这些不含业务口径。

需要向项目负责人另外索取：业务规则文档、真实人工名单、城市与区界配置、数据库备份、对象存储内容、各项密钥。**这些都不要提交到公开仓库。**

## 先确认的事

| 问题 | 影响 |
|---|---|
| 服务器在哪里、域名是否需要备案 | 决定什么时候能对公网开 HTTPS |
| 用虚拟机还是容器 | 现有模板是 systemd + Nginx，用容器要补镜像 |
| 对象存储用哪家 | 已实现阿里云 OSS 和本机目录；换别家要按 `MediaStore` 接口补一个实现 |
| 是否接统一登录 | 不接则原样搬；要接就替换 `server/src/auth/` 与 `app.ts` 的登录检查，角色和片区仍留在本系统 |

## 步骤

1. **搭环境**：装 Node 24、PostgreSQL 16、ffmpeg、Nginx，按 `.env.example` 配环境变量，参考 `deploy/`。运行 `npm run db:migrate`，再跑一遍测试。
2. **配城市**：在 `server/src/import/cities.ts` 换成真实城市与高德区划代码，`stores.ts`、`districts.ts`、`matches.ts`、`routes/monthly.ts` 里的 `demo` / `SL` 一并改掉；覆盖 `lists.ts`。
3. **搬数据**：`pg_dump -Fc` 导出，`pg_restore` 导入；对象按原键复制，不用改库。编号前缀（如 `SL-S-`）随城市代码走，改代码时要与库里已有编号一致。Cookie 名变了，用户要重新登录。门店下线原因的写法也变了，恢复后执行一次（`<旧写法>` 私下移交）：

   ```sql
   BEGIN;
   ALTER TABLE store DROP CONSTRAINT store_offline_ck;
   UPDATE store SET offline_reason = '连续搜不到' WHERE offline_reason = '<旧写法>';
   ALTER TABLE store ADD CONSTRAINT store_offline_ck
     CHECK (offline_reason IS NULL OR offline_reason IN ('连续搜不到', '销售报关店'));
   COMMIT;
   ```

4. **切换**：提前通知销售先把手机里没传完的打卡和录音传完，因为离线发件箱按域名和库名隔离，换了就不会自动补传。随后停写、做最后一次导出、恢复、发布新地址。
5. **收尾**：停旧服务，作废旧密钥，做一次备份恢复演练。

## 上线前要配好的

- 对象存储：CORS 只放自己的域名，`photo/` 与 `audio/` 设生命周期，天数与实际采用的 `media_retention_days` 一致（按私下移交的要求定），桶设为私有。
- Nginx 的内容安全策略要放行对象存储与地图瓦片的域名。
- `APP_ENV=production`、`COOKIE_SECURE=1`，`ALLOW_TEST_ACCOUNTS` 留空。
