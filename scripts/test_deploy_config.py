#!/usr/bin/env python3
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
VALIDATOR=ROOT/"deploy"/"validate_config.py"

BASE={
  "panel_url":"https://127.0.0.1:8888/a5cbfadd",
  "mcp_public_url":"https://mysql.example.com/bt-panel-mcp",
  "oauth_issuer":"https://mysql.example.com:9443",
  "mcp_port":8100,
  "authplane_port":9000,
  "authplane_admin_port":9001,
  "legacy_api_allowlist":{"7.7.0":["site/AddSite","data/getData"]},
  "allow_insecure_tls":True,
  "admin_email":"admin@example.com",
  "allowed_origins":["https://chatgpt.com","https://chat.openai.com"],
}
SECRETS={"baota_api_key":"test-api-key","auth_admin_password":""}

def run(config, secrets=SECRETS, success=True):
    with tempfile.TemporaryDirectory(prefix="bt-mcp-config-test-") as tmp:
        cp=Path(tmp)/"config.json"
        sp=Path(tmp)/"secrets.json"
        cp.write_text(json.dumps(config),encoding="utf-8")
        sp.write_text(json.dumps(secrets),encoding="utf-8")
        result=subprocess.run([sys.executable,str(VALIDATOR),str(cp),str(sp)],text=True,capture_output=True)
        if success and result.returncode:
            raise AssertionError(f"expected valid config: {result.stderr}")
        if not success and result.returncode==0:
            raise AssertionError("invalid config was accepted")
        return result

def main():
    assert "passed" in run(BASE).stdout

    local_ipv6=dict(BASE,panel_url="https://[::1]:8888",allow_insecure_tls=True)
    assert run(local_ipv6).returncode==0

    no_insecure=dict(BASE,allow_insecure_tls=False)
    assert run(no_insecure).returncode==0

    run(dict(BASE,allow_insecure_tls=True,panel_url="https://panel.example.com:8888"),success=False)
    run(dict(BASE,mcp_public_url="http://mysql.example.com/bt-panel-mcp"),success=False)
    run(dict(BASE,mcp_public_url="https://192.0.2.10/bt-panel-mcp",oauth_issuer="https://192.0.2.10:9443"),success=False)
    run(dict(BASE,oauth_issuer="https://other.example.com:9443"),success=False)
    run(dict(BASE,oauth_issuer="https://mysql.example.com"),success=False)
    run(dict(BASE,mcp_port=9000),success=False)
    run(dict(BASE,legacy_api_allowlist={"7.7":["site/AddSite"]}),success=False)
    run(dict(BASE,legacy_api_allowlist={"7.7.0":["site/*"]}),success=False)
    run(dict(BASE,legacy_api_allowlist={"7.7.0":["site/AddSite","site/AddSite"]}),success=False)
    run(dict(BASE,allow_insecure_tls="true"),success=False)
    run(dict(BASE,allowed_origins=["https://chatgpt.com:8443"]),success=False)
    run(BASE,{"baota_api_key":"CHANGE_ME"},success=False)

    print("Deployment config validation tests passed.")

if __name__=="__main__":
    main()
