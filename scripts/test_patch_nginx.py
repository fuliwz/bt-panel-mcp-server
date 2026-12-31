#!/usr/bin/env python3
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PATCHER = ROOT / "deploy" / "patch_nginx.py"

BASE_CONFIG = """# fixture nginx vhost
server {
    listen 80;
    server_name example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name example.com www.example.com;
    ssl_certificate /etc/ssl/example/fullchain.pem;
    ssl_certificate_key /etc/ssl/example/privkey.pem;
    location / {
        proxy_pass http://127.0.0.1:8080;
    }
}
"""


def run_patcher(conf: Path, expect_success: bool = True) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(
        [
            sys.executable, str(PATCHER),
            "--conf", str(conf),
            "--domain", "example.com",
            "--cert", "/etc/ssl/example/fullchain.pem",
            "--key", "/etc/ssl/example/privkey.pem",
            "--auth-port", "9000",
            "--mcp-port", "8100",
            "--mcp-path", "/bt-panel-mcp",
            "--issuer-port", "9443",
        ],
        text=True,
        capture_output=True,
        check=False,
    )
    if expect_success and result.returncode != 0:
        raise AssertionError(f"patcher failed: {result.stdout}\n{result.stderr}")
    if not expect_success and result.returncode == 0:
        raise AssertionError("patcher unexpectedly accepted an unsafe fixture")
    return result


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="bt-mcp-nginx-test-") as tmp:
        conf = Path(tmp) / "vhost.conf"
        conf.write_text(BASE_CONFIG, encoding="utf-8")

        run_patcher(conf)
        patched = conf.read_text(encoding="utf-8")
        assert patched.count("# BEGIN BAOTA PANEL MCP REMOTE") == 1
        assert patched.count("# BEGIN BAOTA PANEL MCP OAUTH") == 1
        assert "location = /bt-panel-mcp {" in patched
        assert "location = /.well-known/oauth-protected-resource/bt-panel-mcp {" in patched
        assert "listen 9443 ssl;" in patched
        assert "proxy_pass http://127.0.0.1:8100/bt-panel-mcp;" in patched

        run_patcher(conf)
        repatched = conf.read_text(encoding="utf-8")
        assert repatched.count("# BEGIN BAOTA PANEL MCP REMOTE") == 1
        assert repatched.count("# BEGIN BAOTA PANEL MCP OAUTH") == 1
        assert repatched.count("listen 9443 ssl;") == 1

        conflict = Path(tmp) / "conflict.conf"
        unsafe = BASE_CONFIG.replace(
            "    location / {",
            "    location = /bt-panel-mcp { return 403; }\n    location / {",
        )
        conflict.write_text(unsafe, encoding="utf-8")
        result = run_patcher(conflict, expect_success=False)
        assert "unmanaged MCP/PRM locations" in result.stderr
        assert conflict.read_text(encoding="utf-8") == unsafe

    print("Nginx patcher fixture tests passed.")


if __name__ == "__main__":
    main()
