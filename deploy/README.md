# 部署模板

通用示例，路径、域名、账号名按自己的环境改。不含任何真实主机信息。

| 文件 | 用途 |
|---|---|
| `nginx.conf.example` | HTTPS、静态网页、`/api/` 反向代理 |
| `systemd/fieldops-api.service` | 后端服务 |
| `systemd/fieldops-retention.*` | 每天的留存清理 |
| `systemd/fieldops-backup.*` | 每天的数据库备份 |
| `pg-backup.sh` | 备份：导出后用公钥证书加密，明文不落盘 |

站点前面若另加访问门并支持换发免输 Cookie，构建前端时设 `VITE_GATE_ISSUE_PATH`；不设就不请求。

约定：代码在 `/srv/fieldops/app`（root 写，服务账号只读），网页在 `/srv/fieldops/www`，环境变量在 `/etc/fieldops/app.env`（权限 640）。备份密文要再同步到另一台机器或对象存储，解密私钥不要放在服务器上。
