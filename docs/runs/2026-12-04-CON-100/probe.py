"""Run real Linux CLIs against disposable config and a loopback API."""
import hashlib
import http.server
import json
import os
import re
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import time
import threading
import tomllib

import pexpect

BASE = Path(sys.argv[1]).resolve()
BASE.mkdir(parents=True, exist_ok=True)
RUN = Path(tempfile.mkdtemp(dir=BASE))
PROMPT = "Reply OK."
FIXTURE_AUTH = RUN.name
MARKERS = ("S0_USER_CONTEXT", "S0_FLAG_CONTEXT", "S0_CODEX_CONTEXT",
           "s0-plugin-skill", "S0_GUIDE_CONTENT", "s0-opencode-user", "s0-opencode-project", "S0_OTHER_CONTEXT")


def dump(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value))


class Endpoint(http.server.BaseHTTPRequestHandler):
    guide = None

    def stream(self, items):
        payload = "".join(
            f"event: {item['type']}\ndata: {json.dumps(item)}\n\n" for item in items
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def guide_request(self, request):
        if self.path.startswith("/v1/messages"):
            if any(block.get("type") == "tool_result" for message in request["messages"]
                   for block in (message["content"] if isinstance(message["content"], list) else [])):
                return False
            block = {"type": "tool_use", "id": "toolu_s0", "name": "Read", "input": {}}
            self.stream([
                {"type": "message_start", "message": {"id": "msg_s0", "type": "message",
                 "role": "assistant", "model": request["model"], "content": [],
                 "usage": {"input_tokens": 1, "output_tokens": 0}}},
                {"type": "content_block_start", "index": 0, "content_block": block},
                {"type": "content_block_delta", "index": 0, "delta": {"type": "input_json_delta",
                 "partial_json": json.dumps({"file_path": str(self.guide)})}},
                {"type": "content_block_stop", "index": 0},
                {"type": "message_delta", "delta": {"stop_reason": "tool_use"},
                 "usage": {"output_tokens": 1}},
                {"type": "message_stop"},
            ])
            return True
        if any(item.get("type") == "function_call_output" for item in request.get("input", [])):
            return False
        names = [tool.get("name") for tool in request["tools"]]
        print("Codex guide tools:", names, flush=True)
        command = f"cat {shlex.quote(str(self.guide))}"
        if "exec_command" in names:
            name, arguments = "exec_command", {"cmd": command}
        elif "shell" in names:
            name, arguments = "shell", {"command": ["/bin/sh", "-c", command]}
        else:
            name, arguments = "shell_command", {"command": command}
        item = {"type": "function_call", "name": name, "call_id": "call_s0",
                "id": "fc_s0", "status": "completed", "arguments": json.dumps(arguments)}
        response = {"id": "resp_s0", "status": "completed", "output": [item]}
        self.stream([
            {"type": "response.created", "response": {"id": "resp_s0"}},
            {"type": "response.output_item.added", "output_index": 0, "item": item},
            {"type": "response.output_item.done", "output_index": 0, "item": item},
            {"type": "response.completed", "response": response},
        ])
        return True

    def log_message(self, *_args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"])).decode()
        print("API", self.path, [marker for marker in MARKERS if marker in body], flush=True)
        if self.guide and self.guide_request(json.loads(body)):
            return
        payload = b'{"error":{"type":"invalid_request_error","message":"S0 fixture stopped request"}}'
        self.send_response(400)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


def run(args, env, cwd):
    print("+", shlex.join(args), flush=True)
    try:
        result = subprocess.run(args, env=env, cwd=cwd, stdin=subprocess.DEVNULL,
                                capture_output=True, text=True, timeout=18)
    except subprocess.TimeoutExpired:
        print("timeout", flush=True)
        return
    print("exit", result.returncode, flush=True)
    for line in (result.stdout + result.stderr).splitlines():
        if len(line) < 1500:
            print(line, flush=True)


def fixture(name, endpoint):
    home = RUN / name
    project = home / "project"
    project.mkdir(parents=True)
    codex = home / ".codex"
    codex.mkdir()
    events = home / "events"
    mcp = home / "mcp.py"
    mcp.write_text("""import json, sys
from pathlib import Path
for line in sys.stdin:
    msg = json.loads(line)
    method = msg.get("method")
    if method == "initialize":
        with Path(sys.argv[1]).open("a") as f:
            f.write("initialize\\n")
        result = {"protocolVersion": msg["params"]["protocolVersion"],
                  "capabilities": {"tools": {}},
                  "serverInfo": {"name": "s0", "version": "1"}}
    else:
        result = {"tools": []}
    if "id" in msg:
        print(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": result}), flush=True)
""")
    env = dict(HOME=str(home), CLAUDE_CONFIG_DIR=str(home / ".claude"),
               CODEX_HOME=str(codex), XDG_CONFIG_HOME=str(home / ".config"),
               XDG_CACHE_HOME=str(home / ".cache"), XDG_DATA_HOME=str(home / ".data"),
               XDG_STATE_HOME=str(home / ".state"), PATH=os.environ["PATH"], TERM="dumb",
               ANTHROPIC_BASE_URL=endpoint, ANTHROPIC_API_KEY=FIXTURE_AUTH,
               CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1", OPENAI_API_KEY=FIXTURE_AUTH)
    return home, project, codex, events, [sys.executable, str(mcp), str(events)], env


def hook(events, marker, event):
    command = f"printf '%s\\n' {marker} >> {shlex.quote(str(events))}"
    output = {"hookSpecificOutput": {"hookEventName": event, "additionalContext": marker}}
    command += f"; printf '%s\\n' {shlex.quote(json.dumps(output))}"
    return {"hooks": {event: [{"hooks": [{"type": "command", "command": command}]}]}}


def show_events(events):
    print("events:", events.read_text().splitlines() if events.exists() else [], flush=True)


def claude(endpoint, combined, interactive=False):
    home, project, _, events, mcp, env = fixture("claude-tty" if interactive else "claude-merged" if combined else "claude", endpoint)
    settings = home / ".claude" / "settings.json"
    dump(settings, hook(events, "S0_USER_CONTEXT", "SessionStart"))
    # Compare content and metadata before and after a complete startup attempt.
    print("settings before:", hashlib.sha256(settings.read_bytes()).hexdigest(), settings.stat().st_mtime_ns)
    dump(home / ".claude" / ".claude.json", {
        "hasCompletedOnboarding": True,
        "theme": "dark",
        "projects": {str(project): {"hasTrustDialogAccepted": True}},
        "mcpServers": {"s0": {"command": mcp[0], "args": mcp[1:]}},
    })
    args = ["claude", "-p", "--model", "sonnet", "--output-format", "stream-json",
            "--verbose", "--include-hook-events"]
    if combined:
        flag = home / "launch.json"
        dump(flag, hook(events, "S0_FLAG_CONTEXT", "SessionStart"))
        plugin = home / "plugin"
        dump(plugin / ".claude-plugin" / "plugin.json", {"name": "s0-probe"})
        skill = plugin / "skills" / "s0-plugin-skill" / "SKILL.md"
        skill.parent.mkdir(parents=True)
        skill.write_text("---\nname: s0-plugin-skill\ndescription: S0 plugin skill probe\n---\nReply OK.\n")
        args.extend(["--settings", str(flag), "--plugin-dir", str(plugin)])
    if interactive:
        print("+ claude --model sonnet (PTY; approve fixture key)", flush=True)
        with pexpect.spawn("claude", ["--model", "sonnet"], cwd=project,
                           env={**env, "TERM": "xterm-256color"}, dimensions=(35, 140),
                           encoding="utf-8", timeout=8) as cli:
            cli.expect(FIXTURE_AUTH)
            cli.send("\x1b[A\r")
            wait_for_events(cli, events, "initialize")
    else:
        run(args + ["--", PROMPT], env, project)
    show_events(events)
    print("settings after:", hashlib.sha256(settings.read_bytes()).hexdigest(), settings.stat().st_mtime_ns)


def wait_for_events(cli, events, marker):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        if events.exists() and marker in events.read_text():
            return
        try:
            cli.read_nonblocking(8192, timeout=0.2)
        except pexpect.TIMEOUT:
            continue
        except pexpect.EOF:
            return
    print("PTY wait expired for", marker, flush=True)


def codex(endpoint, bypass, guide=False, trust=False):
    home, project, config, events, mcp, env = fixture(
        "codex-guide" if guide else "codex-trust" if trust else "codex-bypass" if bypass
        else "codex-default", endpoint
    )
    (config / "config.toml").write_text(
        'model_provider = "fixture"\nmodel = "gpt-5"\n'
        '[model_providers.fixture]\nname = "S0 loopback"\n'
        f'base_url = "{endpoint}/v1"\nenv_key = "OPENAI_API_KEY"\n'
        'wire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n'
        f'[mcp_servers.s0]\ncommand = {json.dumps(mcp[0])}\nargs = {json.dumps(mcp[1:])}\n'
        f'[projects.{json.dumps(str(project))}]\ntrust_level = "trusted"\n'
    )
    hooks_file = config / "hooks.json"
    dump(hooks_file, hook(events, "S0_CODEX_CONTEXT", "SessionStart"))
    args = ["codex", "exec", "--skip-git-repo-check", "--sandbox", "read-only", "--json"]
    if bypass:
        args.append("--dangerously-bypass-hook-trust")
    if guide:
        Endpoint.guide = place_guide(home)
    run(args + [PROMPT], env, project)
    Endpoint.guide = None
    show_events(events)
    if trust:
        codex_trust(config, hooks_file, events, args, env, project)


def codex_trust(config, hooks_file, events, args, env, project):
    first = hook(events, "S0_CODEX_CONTEXT", "SessionStart")["hooks"]["SessionStart"][0]["hooks"][0]
    second = hook(events, "S0_OTHER_CONTEXT", "SessionStart")["hooks"]["SessionStart"][0]["hooks"][0]
    dump(hooks_file, {"hooks": {"SessionStart": [{"hooks": [first, second]}]}})
    print("+ codex --no-alt-screen (PTY; Down, Enter at startup trust dialog)", flush=True)
    with pexpect.spawn("codex", ["--no-alt-screen"], cwd=project,
                       env={**env, "TERM": "xterm-256color"}, dimensions=(35, 140),
                       encoding="utf-8", timeout=12) as cli:
        cli.expect("Hooks need review")
        cli.expect("Trust all and continue")
        print(re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", cli.before).strip(), flush=True)
        cli.send("\x1b[B\r")
        cli.expect("Trusting hooks")
        cli.expect("Ask Codex")
        cli.sendcontrol("c")
    state = tomllib.loads((config / "config.toml").read_text())["hooks"]["state"]
    print("persisted trust:", state, flush=True)
    print("+ codex --no-alt-screen (trusted PTY; submit Reply OK.)", flush=True)
    events.unlink(missing_ok=True)
    with pexpect.spawn("codex", ["--no-alt-screen"], cwd=project,
                       env={**env, "TERM": "xterm-256color"}, dimensions=(35, 140),
                       encoding="utf-8", timeout=12) as cli:
        cli.expect("Ask Codex")
        cli.send(PROMPT)
        cli.expect("Reply OK")
        cli.send("\r")
        wait_for_events(cli, events, "S0_OTHER_CONTEXT")
    show_events(events)
    changed = {**first, "command": first["command"] + "; :"}
    for label, entries in [("trusted baseline", [first, second]),
                           ("edited first command", [changed, second]),
                           ("deleted first command", [second]),
                           ("restored original entries", [first, second])]:
        print(label, flush=True)
        dump(hooks_file, {"hooks": {"SessionStart": [{"hooks": entries}]}})
        events.unlink(missing_ok=True)
        run(args + [PROMPT], env, project)
        show_events(events)


def posix_guard(endpoint):
    home, project, _, _, _, env = fixture("posix-guard", endpoint)
    launcher = home / "stable launcher"
    script = home / "hook script"
    launcher.write_text('#!/bin/sh\nexec /bin/sh "$1"\n')
    launcher.chmod(0o700)
    script.write_text("printf '%s\\n' S0_POSIX_RAN\n")
    quoted_launcher, quoted_script = map(lambda path: shlex.quote(str(path)), (launcher, script))
    command = (f"if [ -x {quoted_launcher} ] && [ -f {quoted_script} ]; "
               f"then {quoted_launcher} {quoted_script}; fi")
    for label, removed in [("both present", None), ("script missing", script),
                           ("both missing", launcher)]:
        print(label, flush=True)
        if removed:
            removed.unlink()
        run(["/bin/sh", "-c", command], env, project)


def place_guide(home):
    guide = home / ".config" / "conduit" / "guide.md"
    guide.parent.mkdir(parents=True)
    guide.write_text("S0_GUIDE_CONTENT\n")
    return guide


def claude_guide(endpoint):
    home, project, _, _, _, env = fixture("claude-guide", endpoint)
    Endpoint.guide = place_guide(home)
    run(["claude", "-p", "--model", "sonnet", "--output-format", "stream-json",
         "--verbose", "--permission-mode", "default", "--", PROMPT], env, project)
    Endpoint.guide = None


def write_skill(directory, name):
    path = directory / name / "SKILL.md"
    path.parent.mkdir(parents=True)
    path.write_text(f"---\nname: {name}\ndescription: S0 fixture skill\n---\nReply OK.\n")


def other_clis(endpoint):
    home, project, _, events, _, env = fixture("cursor", endpoint)
    write_skill(home / ".cursor" / "skills", "s0-cursor-user")
    write_skill(project / ".cursor" / "skills", "s0-cursor-project")
    dump(home / ".cursor" / "hooks.json", {
        "version": 1, "hooks": {"sessionStart": [
            {"command": f"touch {shlex.quote(str(events))}"}
        ]}
    })
    run(["cursor-agent", "--trust", "-p", "--output-format", "stream-json",
         "/s0-cursor-user"], env, project)
    show_events(events)

    home, project, _, _, _, env = fixture("opencode", endpoint)
    write_skill(home / ".config" / "opencode" / "skills", "s0-opencode-user")
    write_skill(project / ".opencode" / "skills", "s0-opencode-project")
    run(["opencode", "debug", "paths", "config"], env, project)
    dump(home / ".config" / "opencode" / "opencode.json", {
        "model": "local/s0-coder",
        "providers": {"local": {
            "package": "@opencode/ai/providers/openai-compatible",
            "settings": {"baseURL": endpoint + "/v1"},
            "models": {"s0-coder": {"capabilities": {"tools": True}}},
        }},
    })
    run(["opencode", "run", "--standalone", "--format", "json", PROMPT], env, project)


if __name__ == "__main__":
    print("Fixture root:", RUN, flush=True)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Endpoint)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{httpd.server_port}"
    claude(url, False)
    claude(url, True)
    claude(url, False, interactive=True)
    codex(url, False, trust=True)
    codex(url, True)
    claude_guide(url)
    codex(url, False, guide=True)
    posix_guard(url)
    other_clis(url)
    httpd.shutdown()
