#!/usr/bin/env python3
import argparse
import re
import shutil
import sys
from pathlib import Path

BEGIN = "# BEGIN BAOTA PANEL MCP REMOTE"
END = "# END BAOTA PANEL MCP REMOTE"

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--conf", required=True)
    ap.add_argument("--domain", required=True)
    ap.add_argument("--cert", required=True)
    ap.add_argument("--key", required=True)
    ap.add_argument("--auth-port", type=int, default=9000)
    ap.add_argument("--mcp-port", type=int, default=8100)
    ap.add_argument("--issuer-port", type=int, default=9443)
    args = ap.parse_args()

    path = Path(args.conf)
    if not path.is_file():
        raise SystemExit(f"Nginx vhost not found: {path}")
    original = path.read_text(encoding="utf-8")
    backup = path.with_name(path.name + ".baota-mcp-backup")
    if not backup.exists():
        shutil.copy2(path, backup)

    if BEGIN in original or END in original:
        raise SystemExit("Managed marker already exists. Remove/repair the previous managed block before reinstalling.")

    # Find the TLS server block matching this MCP vhost, not the port-80 redirect.
    lines = original.splitlines()
    server_starts = [i for i, line in enumerate(lines) if re.match(r"\s*server\s*\{", line)]
    candidates = []
    for start in server_starts:
        depth = 0
        end = None
        for i in range(start, len(lines)):
            depth += lines[i].count("{")
            depth -= lines[i].count("}")
            if depth == 0:
                end = i
                break
        if end is None:
            raise SystemExit("Unbalanced server block braces")
        block = "\n".join(lines[start:end+1])
        if args.domain in block and re.search(r"listen\s+.*443\s+ssl", block):
            candidates.append((start, end, block))
    if len(candidates) != 1:
        raise SystemExit(f"Expected exactly one TLS :443 server block for {args.domain}, found {len(candidates)}")

    start, end, block = candidates[0]
    insertion = f"""
    {BEGIN}
    location = /mcp {{
        proxy_pass http://127.0.0.1:{args.mcp_port}/mcp;
        proxy_http_version 1.1;
        proxy_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }}
    location ^~ /.well-known/oauth-protected-resource/ {{
        proxy_pass http://127.0.0.1:{args.mcp_port}/.well-known/oauth-protected-resource/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }}
    {END}
"""
    # Replace any old exact /mcp or PRM locations only inside the identified TLS block.
    managed_block = re.sub(
        r"(?ms)^\s*location\s*=\s*/mcp\s*\{.*?^\s*\}\s*",
        "",
        block,
    )
    managed_block = re.sub(
        r"(?ms)^\s*location\s+\^~\s+/\.well-known/oauth-protected-resource/\s*\{.*?^\s*\}\s*",
        "",
        managed_block,
    )
    # Insert immediately before the server block's final brace.
    new_block = managed_block[:-1] + insertion + "\n}"
    new_lines = lines[:start] + new_block.splitlines() + lines[end+1:]

    # Add the dedicated OAuth listener without exposing the loopback admin port.
    oauth_block = f"""
server {{
    listen {args.issuer_port} ssl;
    listen [::]:{args.issuer_port} ssl;
    server_name {args.domain};
    ssl_certificate {args.cert};
    ssl_certificate_key {args.key};
    ssl_protocols TLSv1.2 TLSv1.3;
    location / {{
        proxy_pass http://127.0.0.1:{args.auth_port};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
    }}
}}
"""
    new_text = "\n".join(new_lines).rstrip() + "\n" + oauth_block
    path.write_text(new_text, encoding="utf-8")
    print(f"Patched {path}; backup at {backup}")

if __name__ == "__main__":
    main()
