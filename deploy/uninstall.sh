#!/usr/bin/env bash
set -Eeuo pipefail
[[ $EUID -eq 0 ]] || { echo "请使用 root 运行"; exit 1; }

echo "停止并移除 Baota Panel MCP / AuthPlane systemd 服务..."
systemctl disable --now baota-panel-mcp.service 2>/dev/null || true
systemctl disable --now authserver.service 2>/dev/null || true
rm -f /etc/systemd/system/baota-panel-mcp.service
rm -f /etc/systemd/system/authserver.service
systemctl daemon-reload
systemctl reset-failed

echo
echo "服务单元已移除。以下文件和数据均保留："
echo "  /opt/baota-panel-mcp"
echo "  /etc/baota-panel-mcp"
echo "  /var/lib/baota-panel-mcp"
echo "  /var/log/baota-panel-mcp"
echo "  /root/baota-panel-mcp-backups"
echo "  /root/baota-panel-mcp-credentials.txt"
echo
echo "Nginx vhost 不会自动改写或删除。需要回退时，请先核对备份："
echo "  <原 vhost 文件>.baota-mcp-backup"
echo "确认无误后再手动恢复，并执行 nginx -t && systemctl reload nginx。"
echo "本脚本不会删除 AuthPlane 数据库、签名私钥、密钥文件或宝塔 API 配置。"
