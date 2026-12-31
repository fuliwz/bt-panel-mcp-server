#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG="${ROOT}/deploy/config.json"
SECRETS="${ROOT}/deploy/secrets.json"
APP_DIR="/opt/baota-panel-mcp"
ETC_DIR="/etc/baota-panel-mcp"
DATA_DIR="/var/lib/baota-panel-mcp"
LOG_DIR="/var/log/baota-panel-mcp"
BACKUP_ROOT="/root/baota-panel-mcp-backups"
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="${BACKUP_ROOT}/${STAMP}"
AUTH_VERSION="0.2.5"
AUTH_SHA256_AMD64="4546bd26f9e436d06ed95d36fb1b9323a2fd0cfbc1bb14a32224b3bda2fb1331"
AUTH_SHA256_ARM64="dc0ca35a96f82c0779c29fdae93d13a90a72b5ec5987c9319b8e576e8e6ebf33"
AUTH_ASSET="authserver_${AUTH_VERSION}_linux_amd64.tar.gz"
REPO_URL="https://github.com/fuliwz/bt-panel-mcp-server.git"
BRANCH="feature/remote-oauth-deploy"
NGINX_MARKER_BEGIN="# BEGIN BAOTA PANEL MCP REMOTE"
NGINX_MARKER_END="# END BAOTA PANEL MCP REMOTE"
FAILED=1
NGINX_CHANGED=0
AUTH_WAS_INSTALLED=0
MCP_WAS_INSTALLED=0
USER_CREATED=0
BAOTAMCP_USER_CREATED=0
AUTHPLANE_USER_CREATED=0
APP_EXISTED=0
ETC_EXISTED=0
DATA_EXISTED=0
AUTH_BIN_EXISTED=0
AUTH_UNIT_EXISTED=0
MCP_UNIT_EXISTED=0
PREV_AUTH_ACTIVE=""
PREV_MCP_ACTIVE=""
PREV_AUTH_ENABLED=""
PREV_MCP_ENABLED=""
TMP=""

log(){ printf '\n[Baota MCP] %s\n' "$*"; }
die(){ echo "[ERROR] $*" >&2; exit 1; }
need(){ command -v "$1" >/dev/null 2>&1 || die "缺少命令：$1"; }
json(){ python3 - "$CONFIG" "$SECRETS" "$1" <<'PY'
import json,sys
c=json.load(open(sys.argv[1],encoding="utf-8"))
s=json.load(open(sys.argv[2],encoding="utf-8"))
v=c
for p in sys.argv[3].split("."):
    v=v[p]
if isinstance(v,bool):
    print("true" if v else "false")
elif v is None:
    print("")
else:
    print(v)
PY
}
secret(){ python3 - "$CONFIG" "$SECRETS" "$1" <<'PY'
import json,sys
s=json.load(open(sys.argv[2],encoding="utf-8"))
v=s
for p in sys.argv[3].split("."):
    v=v[p]
print(v)
PY
}
rollback(){
  rc=$?
  [[ -n "$TMP" ]] && rm -rf "$TMP" || true
  if [[ $rc -ne 0 && $FAILED -eq 1 ]]; then
    log "部署失败，开始恢复原有服务和配置"
    systemctl stop baota-panel-mcp.service 2>/dev/null || true
    systemctl stop authserver.service 2>/dev/null || true

    if [[ -f "$BACKUP/app" ]]; then
      rm -rf "$APP_DIR"
      cp -a "$BACKUP/app" "$APP_DIR"
    elif [[ -d "$BACKUP/app" ]]; then
      rm -rf "$APP_DIR"
      cp -a "$BACKUP/app" "$APP_DIR"
    elif [[ "$APP_EXISTED" -eq 0 ]]; then
      rm -rf "$APP_DIR"
    fi

    if [[ -f "$BACKUP/etc.tgz" ]]; then
      rm -rf "$ETC_DIR"
      tar -xzf "$BACKUP/etc.tgz" -C /
    elif [[ "$ETC_EXISTED" -eq 0 ]]; then
      rm -rf "$ETC_DIR"
    fi
    if [[ -f "$BACKUP/data.tgz" ]]; then
      rm -rf "$DATA_DIR"
      tar -xzf "$BACKUP/data.tgz" -C /
    elif [[ "$DATA_EXISTED" -eq 0 ]]; then
      rm -rf "$DATA_DIR"
    fi

    if [[ -f "$BACKUP/authserver.service" ]]; then
      cp -a "$BACKUP/authserver.service" /etc/systemd/system/authserver.service
    else
      rm -f /etc/systemd/system/authserver.service
    fi
    if [[ -f "$BACKUP/baota-panel-mcp.service" ]]; then
      cp -a "$BACKUP/baota-panel-mcp.service" /etc/systemd/system/baota-panel-mcp.service
    else
      rm -f /etc/systemd/system/baota-panel-mcp.service
    fi
    if [[ -f "$BACKUP/authserver" ]]; then
      install -m 0755 "$BACKUP/authserver" /usr/local/bin/authserver
    elif [[ "$AUTH_BIN_EXISTED" -eq 0 && "$AUTH_WAS_INSTALLED" -eq 1 ]]; then
      rm -f /usr/local/bin/authserver
    fi

    if [[ "$NGINX_CHANGED" -eq 1 && -f "$BACKUP/nginx.conf" ]]; then
      cp -a "$BACKUP/nginx.conf" "$(json nginx_conf)"
      nginx -t && systemctl reload nginx || log "警告：Nginx 回滚后检查/重载失败，请检查 $BACKUP"
    fi

    systemctl daemon-reload || true
    if [[ "$AUTHPLANE_USER_CREATED" -eq 1 ]]; then userdel authplane 2>/dev/null || true; fi
    if [[ "$BAOTAMCP_USER_CREATED" -eq 1 ]]; then userdel baotamcp 2>/dev/null || true; fi

    if [[ "$PREV_AUTH_ENABLED" == "enabled" || "$PREV_AUTH_ENABLED" == "enabled-runtime" ]]; then
      systemctl enable authserver.service 2>/dev/null || true
    else
      systemctl disable authserver.service 2>/dev/null || true
    fi
    if [[ "$PREV_MCP_ENABLED" == "enabled" || "$PREV_MCP_ENABLED" == "enabled-runtime" ]]; then
      systemctl enable baota-panel-mcp.service 2>/dev/null || true
    else
      systemctl disable baota-panel-mcp.service 2>/dev/null || true
    fi
    if [[ "$PREV_AUTH_ACTIVE" == "active" ]]; then systemctl start authserver.service 2>/dev/null || true; fi
    if [[ "$PREV_MCP_ACTIVE" == "active" ]]; then systemctl start baota-panel-mcp.service 2>/dev/null || true; fi

    log "回滚流程执行完毕。备份和诊断文件：$BACKUP"
  fi
  exit "$rc"
}
trap rollback EXIT

[[ $EUID -eq 0 ]] || die "请使用 root 运行"
[[ -f "$CONFIG" && -f "$SECRETS" ]] || die "请先复制 deploy/config.json.example 和 deploy/secrets.json.example 为 config.json / secrets.json"
chmod 600 "$CONFIG" "$SECRETS"
need python3; need curl; need tar; need xz; need sha256sum; need systemctl; need nginx; need git; need openssl
ensure_node22(){
  local major=0 arch version file node_dir
  if command -v node >/dev/null 2>&1; then
    major="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
  fi
  if [[ "$major" -ge 22 ]] && command -v npm >/dev/null 2>&1; then
    log "Node.js $(node -v) 已满足要求"
    return
  fi
  log "安装官方 Node.js 22 LTS"
  case "$(uname -m)" in
    x86_64|amd64) arch="x64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) die "不支持的 Node.js 架构：$(uname -m)" ;;
  esac
  version="$(curl -fsSL https://nodejs.org/dist/index.json | python3 -c 'import json,sys; data=json.load(sys.stdin); print(next(x["version"] for x in data if x["version"].startswith("v22.") and x.get("lts")))' )"
  file="node-${version}-linux-${arch}.tar.xz"
  mkdir -p /usr/local/lib/nodejs
  curl -fL --retry 3 "https://nodejs.org/dist/${version}/${file}" -o "/tmp/${file}"
  curl -fL --retry 3 "https://nodejs.org/dist/${version}/SHASUMS256.txt" -o /tmp/node-shasums.txt
  grep " ${file}$" /tmp/node-shasums.txt > /tmp/node-shasum-selected.txt || die "Node.js SHA256 项目不存在"
  (cd /tmp && sha256sum -c node-shasum-selected.txt)
  tar -xJf "/tmp/${file}" -C /usr/local/lib/nodejs
  node_dir="/usr/local/lib/nodejs/node-${version}-linux-${arch}"
  [[ -x "${node_dir}/bin/node" && -x "${node_dir}/bin/npm" ]] || die "Node.js 安装文件不完整"
  ln -sfn "${node_dir}/bin/node" /usr/local/bin/node
  ln -sfn "${node_dir}/bin/npm" /usr/local/bin/npm
  ln -sfn "${node_dir}/bin/npx" /usr/local/bin/npx
  hash -r
  node -v
  npm -v
}
ensure_node22
NODE_BIN="$(command -v node)"
[[ -x "$NODE_BIN" ]] || die "Node.js 二进制不可执行：$NODE_BIN"

python3 - "$CONFIG" "$SECRETS" <<'PY'
import json,re,sys,ipaddress
from urllib.parse import urlsplit

with open(sys.argv[1],encoding="utf-8") as f:
    config=json.load(f)
with open(sys.argv[2],encoding="utf-8") as f:
    secrets=json.load(f)

def fail(message):
    raise SystemExit(message)

def parse_url(name, raw, *, require_path=False, root_only=False):
    if not isinstance(raw,str) or not raw:
        fail(f"{name} 必须是非空 HTTPS URL")
    try:
        u=urlsplit(raw)
        _=u.port
    except ValueError as exc:
        fail(f"{name} URL 无效：{exc}")
    if u.scheme != "https" or not u.hostname or u.username or u.password or u.query or u.fragment:
        fail(f"{name} 必须是无账号密码、无 query/fragment 的 HTTPS URL")
    host=u.hostname.lower()
    try:
        ipaddress.ip_address(host)
    except ValueError:
        if not re.fullmatch(r"[a-z0-9.-]+",host) or host.startswith(".") or host.endswith(".") or ".." in host:
            fail(f"{name} 主机名无效")
    if root_only and u.path not in ("", "/"):
        fail(f"{name} 必须是域名根路径，不能包含子路径")
    if require_path and not re.fullmatch(r"/[A-Za-z0-9._~-]+",u.path):
        fail(f"{name} 必须使用一个安全路径段，例如 /bt-panel-mcp")
    return u

items=config.get("legacy_api_allowlist", {})
if not isinstance(items,dict):
    fail("legacy_api_allowlist 必须是对象，按精确面板版本映射 operation ID 数组")
for version, operations in items.items():
    if not isinstance(version,str) or not re.fullmatch(r"\d+\.\d+\.\d+",version):
        fail("legacy_api_allowlist 的键必须是完整版本号，例如 7.7.0")
    if not isinstance(operations,list) or any(not isinstance(x,str) or not re.fullmatch(r"[A-Za-z0-9._-]+/[A-Za-z0-9._-]+",x) for x in operations):
        fail(f"legacy_api_allowlist[{version}] 必须是精确 operation ID 字符串数组")
    if len(operations)!=len(set(operations)):
        fail(f"legacy_api_allowlist[{version}] 不允许重复 operation ID")

panel=parse_url("panel_url",config.get("panel_url"))
mcp=parse_url("mcp_public_url",config.get("mcp_public_url"),require_path=True)
issuer=parse_url("oauth_issuer",config.get("oauth_issuer"),root_only=True)
if panel.path and not re.fullmatch(r"/[A-Za-z0-9._~-]+",panel.path):
    fail("panel_url 的宝塔安全入口只能是单个安全路径段")
if mcp.hostname.lower()!=issuer.hostname.lower():
    fail("mcp_public_url 与 oauth_issuer 必须使用同一个域名；当前 Nginx 部署按同一 TLS vhost 配置")
if mcp.port not in (None,443):
    fail("mcp_public_url 必须通过现有 HTTPS 443 vhost 访问")
if issuer.port is None or not 1024 <= issuer.port <= 65535:
    fail("oauth_issuer 必须明确指定一个 1024-65535 的独立 HTTPS 端口，例如 :9443")

ports=[]
for key in ("mcp_port","authplane_port","authplane_admin_port"):
    value=config.get(key)
    if isinstance(value,bool) or not isinstance(value,int) or not 1024 <= value <= 65535:
        fail(f"{key} 必须是 1024-65535 的整数")
    ports.append(value)
if len(set(ports))!=len(ports):
    fail("mcp_port、authplane_port、authplane_admin_port 必须互不相同")
if issuer.port in ports:
    fail("oauth_issuer 端口不能与服务内部监听端口重复")

allow_insecure=config.get("allow_insecure_tls",False)
if not isinstance(allow_insecure,bool):
    fail("allow_insecure_tls 必须是 JSON boolean")
if allow_insecure and panel.hostname.lower() not in ("127.0.0.1","localhost","::1"):
    fail("只有连接本机 127.0.0.1/localhost/::1 的宝塔面板才能启用 allow_insecure_tls")

email=config.get("admin_email")
if not isinstance(email,str) or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+",email):
    fail("admin_email 格式无效")
origins=config.get("allowed_origins",[])
if not isinstance(origins,list):
    fail("allowed_origins 必须是 HTTPS origin 字符串数组")
for origin in origins:
    u=parse_url("allowed_origins item",origin,root_only=True)
    if u.path not in ("","/") or u.port is not None:
        fail("allowed_origins 只能填写无端口的 HTTPS origin")

api_key=secrets.get("baota_api_key")
if not isinstance(api_key,str) or not api_key or api_key=="CHANGE_ME" or "\n" in api_key or "\r" in api_key:
    fail("secrets.json 中 baota_api_key 必须填写有效单行字符串")
password=secrets.get("auth_admin_password","")
if not isinstance(password,str) or "\n" in password or "\r" in password:
    fail("auth_admin_password 必须是单行字符串")
PY

PANEL_URL="$(json panel_url)"
MCP_URL="$(json mcp_public_url)"
ISSUER="$(json oauth_issuer)"
NGINX_CONF="$(json nginx_conf)"
CERT="$(json tls_cert)"
KEY="$(json tls_key)"
MODE="$(json bt_mode)"
EMAIL="$(json admin_email)"
ALLOW_INSECURE="$(json allow_insecure_tls)"
MCP_PORT="$(json mcp_port)"
AUTH_PORT="$(json authplane_port)"
AUTH_ADMIN_PORT="$(json authplane_admin_port)"
ALLOWED_ORIGINS="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(",".join(d.get("allowed_origins", [])))' "$CONFIG")"
LEGACY_API_ALLOWLIST="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(json.dumps(d.get("legacy_api_allowlist", {}),separators=(",",":")))' "$CONFIG")"
API_KEY="$(secret baota_api_key)"
ADMIN_PASSWORD="$(secret auth_admin_password)"

[[ "$PANEL_URL" == https://* ]] || die "宝塔 API 必须使用 HTTPS"
[[ "$MCP_URL" == https://* ]] || die "mcp_public_url 必须使用 HTTPS"
MCP_PATH="$(python3 - "$MCP_URL" <<'PY'
import re,sys
from urllib.parse import urlparse
u=urlparse(sys.argv[1])
if not u.hostname or not re.fullmatch(r"/[A-Za-z0-9._~-]+",u.path):
    raise SystemExit("mcp_public_url 必须使用一个安全路径段，例如 /bt-panel-mcp")
print(u.path)
PY
)"
MCP_SEGMENT="$(basename "$MCP_PATH")"
[[ "$ISSUER" == https://* ]] || die "oauth_issuer 必须使用 HTTPS"
[[ "$MODE" == readonly || "$MODE" == full ]] || die "bt_mode 只能是 readonly/full"
[[ "$API_KEY" != CHANGE_ME && -n "$API_KEY" ]] || die "请在 secrets.json 填写宝塔 API Key"
[[ "$EMAIL" != CHANGE_ME && "$EMAIL" == *@* ]] || die "请在 config.json 填写 admin_email"
[[ -f "$CERT" && -f "$KEY" ]] || die "TLS 证书或私钥不存在"
[[ -f "$NGINX_CONF" ]] || die "指定的 Nginx vhost 不存在：$NGINX_CONF"
MCP_DOMAIN="$(python3 - "$MCP_URL" <<'PY'
import sys
from urllib.parse import urlsplit
print(urlsplit(sys.argv[1]).hostname)
PY
)"
openssl x509 -in "$CERT" -noout -checkhost "$MCP_DOMAIN" >/dev/null || die "TLS 证书不包含 MCP/OAuth 域名 $MCP_DOMAIN"
CERT_PUB="$(openssl x509 -in "$CERT" -pubkey -noout | openssl pkey -pubin -outform DER | sha256sum | awk '{print $1}')"
KEY_PUB="$(openssl pkey -in "$KEY" -pubout -outform DER -passin pass: | sha256sum | awk '{print $1}')"
[[ -n "$CERT_PUB" && "$CERT_PUB" == "$KEY_PUB" ]] || die "TLS 证书与私钥不匹配或私钥需要口令"

log "记录原状态并建立备份"
[[ -d "$APP_DIR" ]] && APP_EXISTED=1
[[ -d "$ETC_DIR" ]] && ETC_EXISTED=1
[[ -d "$DATA_DIR" ]] && DATA_EXISTED=1
[[ -x /usr/local/bin/authserver ]] && AUTH_BIN_EXISTED=1
[[ -f /etc/systemd/system/authserver.service ]] && AUTH_UNIT_EXISTED=1
[[ -f /etc/systemd/system/baota-panel-mcp.service ]] && MCP_UNIT_EXISTED=1
PREV_AUTH_ACTIVE="$(systemctl is-active authserver.service 2>/dev/null || true)"
PREV_MCP_ACTIVE="$(systemctl is-active baota-panel-mcp.service 2>/dev/null || true)"
PREV_AUTH_ENABLED="$(systemctl is-enabled authserver.service 2>/dev/null || true)"
PREV_MCP_ENABLED="$(systemctl is-enabled baota-panel-mcp.service 2>/dev/null || true)"
mkdir -p "$BACKUP_ROOT" "$BACKUP" "$LOG_DIR"
chmod 700 "$BACKUP_ROOT" "$BACKUP"
cp -a "$NGINX_CONF" "$BACKUP/nginx.conf"
if [[ "$APP_EXISTED" -eq 1 ]]; then cp -a "$APP_DIR" "$BACKUP/app"; fi
if [[ "$ETC_EXISTED" -eq 1 ]]; then tar -czf "$BACKUP/etc.tgz" -C / etc/baota-panel-mcp; fi
if [[ "$DATA_EXISTED" -eq 1 ]]; then tar -czf "$BACKUP/data.tgz" -C / var/lib/baota-panel-mcp; fi
if [[ "$AUTH_BIN_EXISTED" -eq 1 ]]; then cp -a /usr/local/bin/authserver "$BACKUP/authserver"; fi
if [[ "$AUTH_UNIT_EXISTED" -eq 1 ]]; then cp -a /etc/systemd/system/authserver.service "$BACKUP/authserver.service"; fi
if [[ "$MCP_UNIT_EXISTED" -eq 1 ]]; then cp -a /etc/systemd/system/baota-panel-mcp.service "$BACKUP/baota-panel-mcp.service"; fi
mkdir -p "$ETC_DIR" "$DATA_DIR"
chmod 700 "$ETC_DIR" "$DATA_DIR"

log "检测宝塔 API（只读签名请求）"
python3 - "$PANEL_URL" "$API_KEY" "$ALLOW_INSECURE" <<'PY'
import hashlib,sys,time,urllib.request,urllib.parse,ssl,json
base,key,insecure=sys.argv[1:]
t=int(time.time())
token=hashlib.md5((str(t)+hashlib.md5(key.encode()).hexdigest()).encode()).hexdigest()
data=urllib.parse.urlencode({"request_time":t,"request_token":token}).encode()
parsed=urllib.parse.urlsplit(base)
host=(parsed.hostname or "").lower()
is_local=host in ("127.0.0.1","localhost","::1")
if insecure=="true" and not is_local:
    raise SystemExit("拒绝对非本机宝塔地址关闭 TLS 证书校验")
ctx=ssl._create_unverified_context() if insecure=="true" and is_local else ssl.create_default_context()
origin=f"{parsed.scheme}://{parsed.netloc}"
req=urllib.request.Request(origin+"/system?action=GetSystemTotal",data=data,headers={"Content-Type":"application/x-www-form-urlencoded"})
try:
    with urllib.request.urlopen(req,context=ctx,timeout=15) as r: payload=r.read()
except Exception as e: raise SystemExit(f"宝塔 API 连接失败：{e}")
try: result=json.loads(payload)
except Exception: raise SystemExit("宝塔 API 返回非 JSON")
if isinstance(result,dict) and result.get("status") is False: raise SystemExit("宝塔 API 拒绝请求："+str(result.get("msg") or result))
print("宝塔 API 可达，返回 JSON。")
PY

log "检查独立服务账户与安装目录"
if ! id baotamcp >/dev/null 2>&1; then useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin baotamcp; BAOTAMCP_USER_CREATED=1; fi
if ! id authplane >/dev/null 2>&1; then useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin authplane; AUTHPLANE_USER_CREATED=1; fi
mkdir -p "$APP_DIR/releases" "$ETC_DIR" "$DATA_DIR" "$LOG_DIR"
chown -R baotamcp:baotamcp "$APP_DIR" "$LOG_DIR"
chown -R authplane:authplane "$DATA_DIR"
chmod 750 "$APP_DIR" "$APP_DIR/releases" "$DATA_DIR" "$LOG_DIR"
chmod 711 "$ETC_DIR"

log "安装固定 AuthPlane v$AUTH_VERSION 并校验 SHA256"
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64) ASSET="authserver_${AUTH_VERSION}_linux_amd64.tar.gz"; SHA="$AUTH_SHA256_AMD64" ;;
  aarch64|arm64) ASSET="authserver_${AUTH_VERSION}_linux_arm64.tar.gz"; SHA="$AUTH_SHA256_ARM64" ;;
  *) die "当前固定 AuthPlane 版本不支持的架构：$ARCH" ;;
esac
TMP="$(mktemp -d)"
curl -fL --retry 3 --retry-delay 2 "https://github.com/AuthPlane/authserver/releases/download/v${AUTH_VERSION}/${ASSET}" -o "$TMP/authserver.tgz"
echo "$SHA  $TMP/authserver.tgz" | sha256sum -c -
tar -xzf "$TMP/authserver.tgz" -C "$TMP"
install -m 0755 "$TMP/authserver" /usr/local/bin/authserver
authserver version | grep -F "$AUTH_VERSION" >/dev/null || die "AuthPlane 版本校验不匹配"
AUTH_WAS_INSTALLED=1

log "生成安全随机密钥"
# Preserve existing AuthPlane credentials across repeat installs. Rotating these
# values without an explicit migration would invalidate sessions or admin access.
if [[ -f "$ETC_DIR/authserver.env" ]]; then
  [[ -O "$ETC_DIR/authserver.env" ]] || die "authserver.env 必须由 root 拥有，拒绝读取不可信配置"
  SESSION_SECRET="$(sed -n 's/^AUTHPLANE_SESSION_SECRET=//p' "$ETC_DIR/authserver.env" | head -n1)"
  ADMIN_API_KEY="$(sed -n 's/^AUTHPLANE_ADMIN_API_KEY=//p' "$ETC_DIR/authserver.env" | head -n1)"
fi
SESSION_SECRET="${SESSION_SECRET:-$(openssl rand -hex 32)}"
ADMIN_API_KEY="${ADMIN_API_KEY:-$(openssl rand -hex 32)}"
if [[ -f "$ETC_DIR/server.env" ]]; then
  [[ -O "$ETC_DIR/server.env" ]] || die "server.env 必须由 root 拥有，拒绝读取不可信配置"
  CONFIRM_TOKEN="$(sed -n 's/^BT_CONFIRM_TOKEN=//p' "$ETC_DIR/server.env" | head -n1)"
fi
CONFIRM_TOKEN="${CONFIRM_TOKEN:-$(openssl rand -hex 32)}"
install -d -o authplane -g authplane -m 750 "$DATA_DIR/keys"
cat > "$ETC_DIR/authserver.env" <<EOF
AUTHPLANE_SERVER_ISSUER=$ISSUER
AUTHPLANE_SERVER_ADDRESS=127.0.0.1:$AUTH_PORT
AUTHPLANE_SERVER_ALLOWED_ORIGINS=$ALLOWED_ORIGINS
AUTHPLANE_STORAGE_DRIVER=sqlite
AUTHPLANE_STORAGE_SQLITE_PATH=$DATA_DIR/authplane.db
AUTHPLANE_SIGNING_ALGORITHM=ES256
AUTHPLANE_SIGNING_KEY_STORE=keyfile
AUTHPLANE_SIGNING_KEY_PATH=$DATA_DIR/keys
AUTHPLANE_SESSION_SECRET=$SESSION_SECRET
AUTHPLANE_SESSION_SECURE=true
AUTHPLANE_ADMIN_ENABLED=true
AUTHPLANE_ADMIN_ADDRESS=127.0.0.1:$AUTH_ADMIN_PORT
AUTHPLANE_ADMIN_API_KEY=$ADMIN_API_KEY
AUTHPLANE_DCR_MODE=admin_only
AUTHPLANE_CIMD_ENABLED=true
AUTHPLANE_DPOP_ENABLED=false
AUTHPLANE_TOKEN_EXCHANGE_ENABLED=false
AUTHPLANE_CLIENT_CREDENTIALS_ENABLED=false
EOF
chmod 640 "$ETC_DIR/authserver.env"
chown root:authplane "$ETC_DIR/authserver.env"
cat > /etc/systemd/system/authserver.service <<EOF
[Unit]
Description=AuthPlane OAuth Authorization Server
After=network-online.target
Wants=network-online.target
[Service]
Type=simple
User=authplane
Group=authplane
EnvironmentFile=$ETC_DIR/authserver.env
ExecStart=/usr/local/bin/authserver serve
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA_DIR
UMask=0077
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
set -a
source "$ETC_DIR/authserver.env"
set +a
authserver migrate
systemctl enable --now authserver

log "等待 AuthPlane 健康"
for i in $(seq 1 40); do
  if curl -fsS "http://127.0.0.1:$AUTH_PORT/health" >/dev/null; then break; fi
  sleep 1
done
curl -fsS "http://127.0.0.1:$AUTH_PORT/.well-known/oauth-authorization-server" > "$BACKUP/auth-metadata.json" || die "AuthPlane metadata 未就绪"
python3 - "$BACKUP/auth-metadata.json" "$ISSUER" <<'PY'
import json,sys
metadata=json.load(open(sys.argv[1],encoding="utf-8"))
issuer=sys.argv[2]
if metadata.get("issuer") != issuer:
    raise SystemExit("AuthPlane discovery issuer 与 oauth_issuer 配置不一致")
if "S256" not in (metadata.get("code_challenge_methods_supported") or []):
    raise SystemExit("AuthPlane OAuth metadata 未声明 PKCE S256")
if metadata.get("client_id_metadata_document_supported") is not True:
    raise SystemExit("AuthPlane 未声明 CIMD 支持，ChatGPT 客户端身份注册无法按预期工作")
methods=set(metadata.get("token_endpoint_auth_methods_supported") or [])
if not ({"none","private_key_jwt"} & methods):
    raise SystemExit("AuthPlane 未提供 ChatGPT CIMD 支持的 token endpoint auth method（none/private_key_jwt）")
print("OAuth discovery 验证通过：issuer、PKCE S256、CIMD 和 token authentication method 均符合要求。")
PY
# Persist the closed DCR policy in the database as well as the environment.
# ChatGPT uses CIMD when advertised, so an open public registration endpoint is unnecessary.
authserver admin dcr set --mode admin_only

log "创建 AuthPlane Resource 与管理员（幂等检测）"
authserver admin resource list --json > "$TMP/resources.json"
if python3 - "$TMP/resources.json" "$MCP_URL" <<'PY'
import json,sys
data=json.load(open(sys.argv[1],encoding="utf-8"))
def find(x):
    if isinstance(x,dict):
        if x.get("slug")=="baota-panel-mcp": return x
        for v in x.values():
            result=find(v)
            if result: return result
    if isinstance(x,list):
        for v in x:
            result=find(v)
            if result: return result
    return None
resource=find(data)
if not resource: raise SystemExit(42)
uri=resource.get("uri") or resource.get("resource_uri")
if uri!=sys.argv[2]: raise SystemExit("Existing AuthPlane Resource URI mismatch; refusing automatic reuse.")
scopes=resource.get("scopes") or []
names={item.get("name") if isinstance(item,dict) else item for item in scopes}
if not {"tools/readonly","tools/manage"}.issubset(names): raise SystemExit("Existing AuthPlane Resource scope mismatch or missing scopes.")
PY
then
  log "复用已验证的 AuthPlane Resource"
else
  status=$?
  if [[ "$status" -eq 42 ]]; then
    authserver admin resource create --backend-kind mint --slug baota-panel-mcp --display-name "Baota Panel MCP" --uri "$MCP_URL" --scopes 'tools/readonly||Read-only Baota tools' --scopes 'tools/manage||Full Baota management tools'
  else
    die "AuthPlane existing Resource could not be verified"
  fi
fi
curl -fsS -H "Authorization: Bearer $ADMIN_API_KEY" --get --data-urlencode "email=$EMAIL" \
  "http://127.0.0.1:$AUTH_ADMIN_PORT/admin/users" > "$TMP/users.json" \
  || die "无法通过 AuthPlane Admin API 查询管理员；停止部署"
if python3 - "$TMP/users.json" "$EMAIL" <<'PY'
import json,sys
data=json.load(open(sys.argv[1],encoding="utf-8"))
target=sys.argv[2]
def contains(x):
    if isinstance(x,dict):
        if x.get("email")==target: return True
        return any(contains(v) for v in x.values())
    if isinstance(x,list): return any(contains(v) for v in x)
    return False
if not contains(data): raise SystemExit(42)
PY
then
  USER_CREATED=0
  log "管理员账号已存在；安装器不会重置其密码"
else
  status=$?
  if [[ "$status" -eq 42 ]]; then
    [[ -n "$ADMIN_PASSWORD" ]] || ADMIN_PASSWORD="$(openssl rand -base64 24 | tr -d '=+/\n' | cut -c1-28)"
    authserver admin user create --email "$EMAIL" --password "$ADMIN_PASSWORD" --name "Baota MCP Admin" --role admin
    USER_CREATED=1
  else
    die "AuthPlane user list response is invalid"
  fi
fi

log "构建项目（Node.js / TypeScript）"
RELEASE="$APP_DIR/releases/$STAMP"
mkdir -p "$RELEASE"
git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$RELEASE/src"
cd "$RELEASE/src"
npm ci
npm test
mkdir -p "$RELEASE/app"
cp -a package.json package-lock.json tsconfig.json src dist "$RELEASE/app/"
chown -R baotamcp:baotamcp "$RELEASE"
ln -sfn "$RELEASE/src" "$APP_DIR/current"

log "写入 MCP 服务环境"
cat > "$ETC_DIR/server.env" <<EOF
BT_PANEL_URL=$PANEL_URL
BT_API_KEY=$API_KEY
BT_ALLOW_INSECURE_TLS=$ALLOW_INSECURE
BT_MODE=$MODE
BT_CONFIRM_TOKEN=$CONFIRM_TOKEN
BT_COMPAT_API_ALLOWLIST='$LEGACY_API_ALLOWLIST'
BT_COMPAT_ALLOW_UNKNOWN_VERSION=false
MCP_HOST=127.0.0.1
MCP_PORT=$MCP_PORT
AUTHPLANE_ISSUER=$ISSUER
AUTHPLANE_RESOURCE=$MCP_URL
NODE_ENV=production
EOF
chmod 640 "$ETC_DIR/server.env"
chown root:baotamcp "$ETC_DIR/server.env"

cat > /etc/systemd/system/baota-panel-mcp.service <<EOF
[Unit]
Description=Baota Panel MCP Remote Server
After=network-online.target authserver.service
Requires=authserver.service
Wants=network-online.target
[Service]
Type=simple
User=baotamcp
Group=baotamcp
WorkingDirectory=$APP_DIR/current
EnvironmentFile=$ETC_DIR/server.env
ExecStart=$NODE_BIN $APP_DIR/current/dist/http.js
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$LOG_DIR
UMask=0077
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload

log "更新 Nginx（带 marker，先备份，nginx -t 失败自动还原）"
NGINX_CHANGED=1
python3 "$ROOT/deploy/patch_nginx.py" --conf "$NGINX_CONF" --domain "$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["mcp_public_url"].split("/")[2].split(":")[0])' "$CONFIG")" --cert "$CERT" --key "$KEY" --auth-port "$AUTH_PORT" --mcp-port "$MCP_PORT" --mcp-path "$MCP_PATH" --issuer-port "$(python3 -c 'import json,sys;from urllib.parse import urlsplit;print(urlsplit(json.load(open(sys.argv[1]))["oauth_issuer"]).port)' "$CONFIG")"
nginx -t
systemctl reload nginx

log "OAuth 9443 已就绪，启动 MCP 服务"
systemctl enable --now baota-panel-mcp
MCP_WAS_INSTALLED=1

log "验证服务端口和元数据"
systemctl is-active --quiet authserver || die "AuthPlane 服务未运行"
systemctl is-active --quiet baota-panel-mcp || die "MCP 服务未运行"
for i in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:$MCP_PORT/.well-known/oauth-protected-resource/$MCP_SEGMENT" > "$BACKUP/prm.json"; then break; fi
  sleep 1
done
[[ -s "$BACKUP/prm.json" ]] || { journalctl -u baota-panel-mcp -n 100 --no-pager > "$BACKUP/mcp-journal.txt"; die "MCP PRM metadata 未就绪"; }
python3 - "$BACKUP/prm.json" "$MCP_URL" "$ISSUER" <<'PY'
import json,sys
metadata=json.load(open(sys.argv[1],encoding="utf-8"))
if metadata.get("resource") != sys.argv[2]:
    raise SystemExit("MCP Protected Resource Metadata 的 resource URI 不匹配")
if sys.argv[3] not in (metadata.get("authorization_servers") or []):
    raise SystemExit("MCP Protected Resource Metadata 未引用配置的 OAuth issuer")
print("MCP Protected Resource Metadata 验证通过。")
PY
ISSUER_HOST="$(python3 -c 'import json,sys;from urllib.parse import urlparse;print(urlparse(json.load(open(sys.argv[1]))["oauth_issuer"]).hostname)' "$CONFIG")"
ISSUER_PORT="$(python3 -c 'import json,sys;from urllib.parse import urlparse;print(urlparse(json.load(open(sys.argv[1]))["oauth_issuer"]).port or 443)' "$CONFIG")"
curl -fsS --resolve "$ISSUER_HOST:$ISSUER_PORT:127.0.0.1" "$ISSUER/.well-known/oauth-authorization-server" >/dev/null || die "OAuth issuer HTTPS 入口检查失败"

mkdir -p /root
cat > /root/baota-panel-mcp-credentials.txt <<EOF
Baota Panel MCP
OAuth issuer: $ISSUER
MCP resource: $MCP_URL
AuthPlane Admin email: $EMAIL
AuthPlane Admin API key: $ADMIN_API_KEY
MCP high-risk confirmation token: $CONFIRM_TOKEN
EOF
if [[ "$USER_CREATED" -eq 1 ]]; then
  printf 'AuthPlane Admin password: %s\n' "$ADMIN_PASSWORD" >> /root/baota-panel-mcp-credentials.txt
else
  printf 'AuthPlane Admin password: existing account unchanged; installer did not reset it.\\n' >> /root/baota-panel-mcp-credentials.txt
fi
chmod 600 /root/baota-panel-mcp-credentials.txt
FAILED=0
log "安装完成"
echo "MCP URL: $MCP_URL"
echo "OAuth Issuer: $ISSUER"
echo "管理凭据：/root/baota-panel-mcp-credentials.txt"
echo "默认模式：$MODE"
echo "公网仅需 443 和 9443；不要开放 8100/9000/9001/3306。"
