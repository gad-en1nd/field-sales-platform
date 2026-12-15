#!/usr/bin/env bash
# 数据库每日备份：pg_dump → 用公钥证书加密 → 本机留最近 7 份。密文需另行同步到别处。
# 恢复：openssl cms -decrypt -inform DER -inkey 私钥.pem -in 备份文件 | pg_restore -d 目标库
set -euo pipefail
DB=${DB:-fieldops}
CERT=${CERT:-/etc/fieldops/backup-cert.pem}
DIR=${DIR:-/var/backups/fieldops}
umask 077
install -d -m 700 "$DIR"
out="$DIR/$DB-$(date +%Y%m%d-%H%M%S).dump.p7m"
runuser -u postgres -- pg_dump -Fc "$DB" \
  | openssl cms -encrypt -binary -stream -aes-256-cbc -outform DER "$CERT" > "$out"
[[ -s $out ]] || { echo "备份文件为空"; exit 1; }
find "$DIR" -name "$DB-*.dump.p7m" -type f | sort -r | tail -n +8 | xargs -r rm -f
echo "备份完成：$out"
