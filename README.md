# 地推作战台

给线下销售团队用的拜访管理系统：运营排计划、看数据，销售在手机上按计划跑店、打卡、拍照、录音，月底导入对账单看门店供货变化。

> **这是脱敏后的交接版本。** 仓库里的城市、区县、门店、客户、人员、手机号和金额全部是虚构的，由脚本或测试代码生成。真实业务数据、客户名单、业务规则文档、服务器配置和密钥都不在这里，由项目负责人另行私下移交。

## 结构

| 目录 | 内容 |
|---|---|
| `server/` | 后端：Node.js + TypeScript、Fastify、Drizzle、PostgreSQL |
| `web/` | 前端：Vue 3 + Vite 单页应用，电脑、平板、手机共用一套 |
| `shared/` | 前后端共用：坐标换算、距离、打卡预判、标签规则 |
| `scripts/` | `make-demo-data.mjs`：生成虚构的示例城市和门店 |
| `deploy/` | systemd、Nginx、数据库备份的通用模板 |
| `docs/` | 架构与交接说明 |

先读 [架构说明](docs/architecture.md)，再读 [迁移与交接](docs/handover.md)。

## 本机跑起来

需要 Node ≥ 22、PostgreSQL ≥ 16；录音转码另需 ffmpeg。

```bash
createuser fieldops && createdb -O fieldops fieldops_dev && createdb -O fieldops fieldops_test
node scripts/make-demo-data.mjs     # 生成 data/，不进仓库
cd server && npm ci
npm run db:migrate                  # 建表
npm run import:cities               # 示例城市
npm run import:districts            # 示例区县
npm run import:stores               # 1,400 家虚构门店
npm run seed:org                    # 示例销售与片区分配
read -s TEST_ACCOUNT_PASSWORD && export TEST_ACCOUNT_PASSWORD   # 自己定一个密码，输入不回显
npm run seed:test-accounts          # 测试账号，手机号见 src/import/test-accounts.ts
npm run dev                         # http://127.0.0.1:3000
```

另开一个终端起前端：

```bash
cd web && npm ci && npm run dev     # http://127.0.0.1:5173，/api 自动转给后端
```

地图底图用高德公开瓦片，示例门店的位置是随机生成的，和底图上的真实地点没有关系。

## 测试与构建

```bash
cd server && npm run typecheck && npm test    # 每次清空重建 fieldops_test，不要指向有数据的库
cd web && npm run build
```

测试库地址可用 `TEST_DATABASE_URL` 覆盖。环境变量清单见 [.env.example](.env.example)。

## 许可

未附开源许可证，保留所有权利。公开仅用于交接查阅。
