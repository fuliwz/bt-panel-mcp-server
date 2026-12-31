#!/usr/bin/env python3
import json,re,sys,ipaddress
from urllib.parse import urlsplit

if len(sys.argv) != 3:
    raise SystemExit("usage: validate_config.py config.json secrets.json")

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
for label, host in (("mcp_public_url",mcp.hostname),("oauth_issuer",issuer.hostname)):
    try:
        ipaddress.ip_address(host)
        fail(f"{label} 必须使用 DNS 域名，不支持将 IP 地址作为公网 OAuth 域名")
    except ValueError:
        pass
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

print("Deployment configuration validation passed.")
