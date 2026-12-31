#!/usr/bin/env python3
import argparse
import re
import shutil
from pathlib import Path

BEGIN = "# BEGIN BAOTA PANEL MCP REMOTE"
END = "# END BAOTA PANEL MCP REMOTE"
OAUTH_BEGIN = "# BEGIN BAOTA PANEL MCP OAUTH"
OAUTH_END = "# END BAOTA PANEL MCP OAUTH"


def replace_managed(text: str, begin: str, end: str) -> str:
    has_begin, has_end = begin in text, end in text
    if has_begin != has_end:
        raise SystemExit(f"Incomplete managed Nginx markers: {begin}")
    if has_begin:
        pattern = re.compile(re.escape(begin) + r".*?" + re.escape(end), re.S)
        text, count = pattern.subn("", text, count=1)
        if count != 1:
            raise SystemExit(f"Cannot safely replace Nginx block: {begin}")
    return text


def find_server_blocks(lines):
    starts = [i for i, line in enumerate(lines) if re.match(r"\s*server\s*\{", line)]
    for start in starts:
        depth = 0
        end = None
        for i in range(start, len(lines)):
            depth += lines[i].count("{")
            depth -= lines[i].count("}")
            if depth == 0:
                end = i
                break
        if end is None:
            raise SystemExit("Unbalanced Nginx server block braces")
        yield start, end, "\n".join(lines[start:end + 1])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--conf", required=True)
    ap.add_argument("--domain", required=True)
    ap.add_argument("--cert", required=True)
    ap.add_argument("--key", required=True)
    ap.add_argument("--auth-port", type=int, default=9000)
    ap.add_argument("--mcp-port", type=int, default=8100)
    ap.add_argument("--mcp-path", default="/bt-panel-mcp")
    ap.add_argument("--issuer-port", type=int, default=9443)
    args = ap.parse_args()

    if not re.fullmatch(r"[A-Za-z0-9.-]+", args.domain):
        raise SystemExit("Invalid domain")
    if not re.fullmatch(r"/[A-Za-z0-9._~-]+", args.mcp_path):
        raise SystemExit("MCP path must be a single safe path segment")
    path = Path(args.conf)
    if not path.is_file():
        raise SystemExit(f"Nginx vhost not found: {path}")

    original = path.read_text(encoding="utf-8")
    backup = path.with_name(path.name + ".baota-mcp-backup")
    if not backup.exists():
        shutil.copy2(path, backup)

    # Remove only our own managed blocks, making repeated installs safe.
    text = replace_managed(original, BEGIN, END)
    text = replace_managed(text, OAUTH_BEGIN, OAUTH_END)
    lines = text.splitlines()

    matches = []
    for start, end, block in find_server_blocks(lines):
        if args.domain in block and re.search(r"listen\s+.*443\s+ssl", block):
            matches.append((start, end, block))
    if len(matches) != 1:
        raise SystemExit(
            f"Expected exactly one TLS :443 server block for {args.domain}, found {len(matches)}"
        )

    start, end, block = matches[0]
    prm_path = "/.well-known/oauth-protected-resource" + args.mcp_path
    if re.search(
        rf"location\s*=\s*{re.escape(args.mcp_path)}\s*\{{|location\s*=\s*{re.escape(prm_path)}\s*\{{",
        block,
    ):
        raise SystemExit(
            "The target vhost already has unmanaged MCP/PRM locations. Review them manually."
        )

    mcp_block = f"""
    {BEGIN}
    location = {args.mcp_path} {{
        proxy_pass http://127.0.0.1:{args.mcp_port}{args.mcp_path};
        proxy_http_version 1.1;
        proxy_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }}
    location = {prm_path} {{
        proxy_pass http://127.0.0.1:{args.mcp_port}{prm_path};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }}
    {END}
"""
    new_block = block[:-1] + mcp_block + "\n}"
    lines = lines[:start] + new_block.splitlines() + lines[end + 1:]
    text = "\n".join(lines).rstrip()

    # Do not overwrite an independently configured listener on the OAuth port.
    for _, _, existing in find_server_blocks(text.splitlines()):
        if (
            re.search(rf"listen\s+(?:\[::\]:)?{args.issuer_port}\s+ssl", existing)
            and args.domain in existing
        ):
            raise SystemExit(
                f"An unmanaged server block already listens on {args.issuer_port} for {args.domain}"
            )

    oauth_block = f"""
{OAUTH_BEGIN}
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
{OAUTH_END}
"""
    new_text = text + "\n\n" + oauth_block
    temp = path.with_name(path.name + ".baota-mcp.tmp")
    temp.write_text(new_text, encoding="utf-8")
    shutil.copystat(path, temp)
    temp.replace(path)
    print(f"Patched {path}; backup at {backup}")


if __name__ == "__main__":
    main()
