# 宝塔 MCP 远程 OAuth 一键部署

本分支在原始 bt-panel-mcp-server 工具目录上增加远程 Streamable HTTP 与 AuthPlane OAuth 部署层。

## 特性
- 原有 STDIO 模式保留；部署模式额外提供 Streamable HTTP。
- AuthPlane 0.2.5，OAuth 2.1/PKCE 由 AuthPlane 处理。
- 默认 BT_MODE=readonly；切换 full 才开放原项目 full 工具。
- JSON 配置与单独 secrets.json；敏感文件权限 0600。
- Nginx 443 代理到 127.0.0.1:8100，9443 代理到 127.0.0.1:9000。
- 本机宝塔 API 地址支持自签名证书显式信任（仅显式设置 allow_insecure_tls=true 时）。

## 系统要求
- Linux amd64/arm64，systemd，现有 Nginx 和有效 TLS 证书。
- Node.js >=22（安装器会自动检测并安装官方 Node.js 22 LTS，同时校验 SHA256）。
- 宝塔 API 已开启，API 白名单包含 127.0.0.1。
- TCP 443/9443 可从 ChatGPT 客户端访问。不要开放 8100/9000/9001/3306。

## 部署
1. 复制 deploy/config.json.example 为 deploy/config.json。
2. 复制 deploy/secrets.json.example 为 deploy/secrets.json。
3. 填写面板 URL、安全入口、宝塔 API Key、管理员邮箱。
4. 将 config/secrets 两个 JSON 放在 installer 可读取的同一 deploy 目录。
5. 运行：`sudo bash deploy/install.sh`

安装器会检测现有 Nginx vhost、证书、systemd、端口；创建隔离的 authplane / baotamcp 服务账户；下载 AuthPlane v0.2.5 并校验官方 SHA256；创建 OAuth Resource 与管理员；构建项目；先配置 Nginx 9443，再启动 MCP；最后检查 OAuth metadata 与 MCP PRM metadata。
安装不会修改 MySQL 用户权限，不会开放数据库端口，也不覆盖原有 Python MCP 服务。

## OAuth URLs
- MCP resource: `https://mysql.2028ios.top/mcp`
- Issuer: `https://mysql.2028ios.top:9443`
- Protected Resource Metadata: `https://mysql.2028ios.top/.well-known/oauth-protected-resource/mcp`
- Authorization Server Metadata: `https://mysql.2028ios.top:9443/.well-known/oauth-authorization-server`

首次部署默认 readonly。full 模式可执行破坏性管理操作，请在确认安全策略后再启用。

## 卸载
`sudo bash deploy/uninstall.sh` 仅停止并移除两个 systemd 单元，保留应用、配置、OAuth 数据库、签名密钥、备份与凭据。Nginx vhost 不会自动更改；需要回退时，先核对 `<原 vhost>.baota-mcp-backup`，确认无误后手动恢复。
