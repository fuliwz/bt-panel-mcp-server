#!/usr/bin/env python3
"""Regression checks for deployment installer security-sensitive behavior."""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
INSTALLER = ROOT / "deploy" / "install.sh"
source = INSTALLER.read_text(encoding="utf-8")

# Node.js archive URLs must expand shell variables and checksum lookup must use
# the official versioned latest-v22.x checksum manifest.
for expected in (
    'file="node-${version}-linux-${arch}.tar.xz"',
    'https://nodejs.org/dist/${version}/${file}',
    'https://nodejs.org/download/release/latest-v22.x/SHASUMS256.txt',
):
    assert expected in source, f"Missing expected Node.js download logic: {expected}"
assert "\\${" not in source, "Found escaped shell variable expansion in installer"

# The installer runs with umask 077. The Node.js parent directory must still
# be traversable by the dedicated baotamcp system user.
assert "install -d -o root -g root -m 755 /usr/local/lib/nodejs" in source, (
    "Node.js runtime directory must be explicitly installed with mode 0755"
)
assert 'runuser -u baotamcp -- "$NODE_BIN" --version' in source, (
    "Installer must test Node.js execution as the MCP service account"
)

# AuthPlane SQLite migrations must run as the same unprivileged account as the
# systemd service. Otherwise root creates a database the service cannot open.
assert "need runuser" in source, "Installer must verify runuser is available"
assert re.search(
    r"runuser\s+-u\s+authplane\s+--\s+/bin/bash\s+-c\s+['\"]",
    source,
), "AuthPlane migration must execute under the authplane account"
assert "exec /usr/local/bin/authserver migrate" in source
assert not re.search(r"(?m)^\s*authserver migrate\s*$", source), (
    "Found a direct root-context authserver migration"
)
assert re.search(r"(?m)^User=authplane\s*$", source), (
    "AuthPlane systemd service must run as authplane"
)

# AuthPlane admin CLI commands must use the same DB/config as the running service.
# AuthPlane CLI opens storage directly; it does not call the Admin HTTP server.
assert "authcli() {" in source, "Installer must define an AuthPlane CLI wrapper"
assert 'source "$1"' in source, "AuthPlane CLI wrapper must load authserver.env"
assert "runuser -u authplane" in source, "AuthPlane CLI must run as the authplane service account"
for command in (
    "authcli admin dcr set",
    "authcli admin resource list",
    "authcli admin resource create",
    "authcli admin user create",
):
    assert command in source, f"AuthPlane CLI call must use service config: {command}"
assert not re.search(r"(?m)^\\s*authserver admin ", source), (
    "Found an AuthPlane admin CLI call bypassing the service environment"
)

print("Deployment installer regression tests passed.")
