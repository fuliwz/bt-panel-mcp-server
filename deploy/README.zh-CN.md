# 宝塔 MCP 远程 OAuth 一键部署

本分支在原始 bt-panel-mcp-server 工具目录上增加远程 Streamable HTTP、AuthPlane OAuth 和面板版本兼容策略。

## 特性
- 原有 STDIO 模式保留；部署模式额外提供 Streamable HTTP。
- AuthPlane 0.2.5，OAuth 2.1/PKCE 由 AuthPlane 处理。
- 默认 `BT_MODE=readonly`；切换 full 才开放原项目管理工具。
- JSON 配置与单独 secrets.json；敏感文件权限 0600。
- Nginx 443 代理 MCP（默认 127.0.0.1:8100），9443 代理 OAuth（默认 127.0.0.1:9000）。
- 宝塔 API 默认验证 TLS；本机自签名证书必须显式 `allow_insecure_tls=true`。
- 启动后可通过 `get_panel_compatibility` 检测宝塔版本和兼容策略。

## 系统要求
- Linux amd64/arm64，systemd，现有 Nginx 和有效 TLS 证书。
- Node.js >=22（安装器会自动检测并安装官方 Node.js 22 LTS，同时校验 SHA256）。
- 宝塔 API 已开启，API 白名单包含 127.0.0.1。
- TCP 443/9443 可从 ChatGPT 客户端访问。不要开放 8100/9000/9001/3306。

## 部署
1. 复制 `deploy/config.json.example` 为 `deploy/config.json`。
2. 复制 `deploy/secrets.json.example` 为 `deploy/secrets.json`。
3. 填写面板 URL、安全入口、宝塔 API Key、管理员邮箱。
4. 默认 `legacy_api_allowlist: {}`。只有在同版本面板逐项验证请求、参数和结果后，才按精确面板版本添加允许项，例如：
```json
"legacy_api_allowlist": {
  "7.7.0": ["site/AddSite", "data/getData"]
}
```
不同面板版本必须分开配置；不支持通配符，不要把一个版本的验证结果套用到另一个版本。少数内置封装动作未列在 369 项目录中，但使用同样的精确 `模块/动作` 标识单独保护，例如域名解绑 `site/DelDomain`、备份删除 `site/DelBackup`；仅在相同面板版本验证后添加。
5. 运行：`sudo bash deploy/install.sh`。

安装器会检查 Nginx vhost、证书、systemd、端口及宝塔 API 连通性；创建隔离的 authplane / baotamcp 服务账户；下载固定版本 AuthPlane 并校验 SHA256；创建 OAuth Resource 与管理员；构建项目；配置 Nginx；最后检查服务与 OAuth 元数据。
安装器不修改 MySQL 用户权限，不开放数据库端口，也不覆盖原有 Python MCP 服务。

## 7.7.0 等旧版面板兼容策略

内置 369 项 API 目录的资料基线为宝塔 v11.7.0。它是接口目录，不代表 7.7.0 或任何旧版面板都实现了全部接口。

- `get_panel_compatibility` 会调用只读的 `GetSystemTotal`，从响应的 `version` 字段识别面板版本。
- 检测到低于 v11.7.0 的面板时，通用 `call_bt_api` 默认拒绝调用目录接口，避免把新版本 API 误当作旧版已支持接口。
- 需要先在同版本测试面板逐项验证请求路由、参数和响应，再把精确的操作 ID 写入对应版本的 `legacy_api_allowlist` 数组，例如 `7.7.0` 下的 `site/AddSite`。不要将整个模块或通配符加入白名单。
- 通过安装配置生成的服务环境变量为 `BT_COMPAT_API_ALLOWLIST`。变更后须重启 `baota-panel-mcp.service`。
- 对 7.7.0 的高层网站、文件、日志工具也会检查其底层 API 操作 ID；需独立实测并逐项加入对应版本白名单；当前没有 7.7.0 实机结果，因此不宣称这些操作全部兼容，也不会自动改写未知参数。

`BT_COMPAT_ALLOW_UNKNOWN_VERSION=true` 只用于确认过版本接口响应格式的特殊面板环境。默认关闭；版本无法识别时，通用官方 API 调用会被阻止。

## OAuth URLs（按示例配置）
- MCP resource: `https://mysql.2028ios.top/bt-panel-mcp`
- Issuer: `https://mysql.2028ios.top:9443`
- Protected Resource Metadata: `https://mysql.2028ios.top/.well-known/oauth-protected-resource/bt-panel-mcp`
- Authorization Server Metadata: `https://mysql.2028ios.top:9443/.well-known/oauth-authorization-server`

首次部署默认 readonly。full 模式可执行服务器管理操作，写入类操作另需匹配服务端确认码；生产环境应保留备份和回滚措施。

## 卸载
`sudo bash deploy/uninstall.sh` 仅停止并移除两个 systemd 单元，保留应用、配置、OAuth 数据库、签名密钥、备份与凭据。Nginx vhost 不会自动更改；需要回退时，先核对原 vhost 的 `.baota-mcp-backup` 备份，再手动恢复。
