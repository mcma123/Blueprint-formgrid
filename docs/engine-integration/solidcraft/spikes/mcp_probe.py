"""Phase 0 MCP probe for SolidCraft.

Starts `solidcraft-cli mcp --headless` over stdio, then:
lists tools (incl. --all-tools), finds a command, builds a box via call_command,
measures it, saves the native design and exports STEP. Writes the discovered
tool schemas to ../mcp-tools-schemas.json.

Usage: python -I mcp_probe.py <solidcraft-cli path> <output dir>
Env: SOLIDCRAFT_GPU=cpu is set for the child (Intel Vulkan driver crashes on .sc preview render).
"""
import json
import os
import subprocess
import sys
from pathlib import Path

cli, out_dir = sys.argv[1], Path(sys.argv[2]).resolve()
out_dir.mkdir(parents=True, exist_ok=True)
here = Path(__file__).resolve().parent

env = dict(os.environ, SOLIDCRAFT_GPU="cpu")
proc = subprocess.Popen(
    [cli, "mcp", "--headless", "--structured", "--all-tools",
     "--require-allow-path", "--allow-path", str(out_dir), "--param-check", "strict"],
    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    env=env, text=True, encoding="utf-8", bufsize=1,
)
_next_id = 0


def rpc(method, params=None, notify=False):
    global _next_id
    msg = {"jsonrpc": "2.0", "method": method}
    if params is not None:
        msg["params"] = params
    if not notify:
        _next_id += 1
        msg["id"] = _next_id
    proc.stdin.write(json.dumps(msg) + "\n")
    proc.stdin.flush()
    if notify:
        return None
    while True:
        line = proc.stdout.readline()
        if not line:
            raise RuntimeError("server closed: " + proc.stderr.read())
        reply = json.loads(line)
        if reply.get("id") == msg["id"]:
            if "error" in reply:
                raise RuntimeError(f"{method}: {reply['error']}")
            return reply["result"]


def tool(name, args):
    res = rpc("tools/call", {"name": name, "arguments": args})
    text = " ".join(c.get("text", "") for c in res.get("content", []) if c.get("type") == "text")
    ok = not res.get("isError", False)
    print(f"[{'OK ' if ok else 'ERR'}] {name}: {text[:400]}")
    return res


init = rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                          "clientInfo": {"name": "formgrid-probe", "version": "0.0.1"}})
print("server:", init.get("serverInfo"), "protocol:", init.get("protocolVersion"))
rpc("notifications/initialized", notify=True)

tools = rpc("tools/list")["tools"]
print("tools:", len(tools), sorted(t["name"] for t in tools))
(here.parent / "mcp-tools-schemas.json").write_text(json.dumps(tools, indent=2), encoding="utf-8")

tool("version", {})
tool("find_commands", {"query": "box", "limit": 3})
tool("call_command", {"id": "parameters.add", "params": {"name": "side", "expression": "20 mm"}})
tool("call_command", {"id": "solid.box", "params": {"length": "side", "width": "side", "height": "side", "body_name": "Cube"}})
m = tool("measure", {})
tool("save", {"path": str(out_dir / "mcp-cube.sc")})
tool("export", {"path": str(out_dir / "mcp-cube.step")})
tool("export", {"path": "C:/Windows/Temp/escape.step"})  # must be refused: outside --allow-path
proc.stdin.close()
proc.wait(timeout=30)
print("files:", sorted(p.name for p in out_dir.iterdir() if p.name.startswith("mcp-")))
