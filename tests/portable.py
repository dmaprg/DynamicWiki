"""Exercise the ZIP on a matching Windows or Linux host without a system Node."""
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import urllib.request
import zipfile


windows = os.name == "nt"
platform = "windows" if windows else "linux"
version = json.loads(Path("package.json").read_text())["version"]
archive = Path("release", f"dynamicwiki-{version}-{platform}-x64.zip")
expected = archive.with_suffix(".zip.sha256").read_text().split()[0]
assert hashlib.sha256(archive.read_bytes()).hexdigest() == expected
with tempfile.TemporaryDirectory(prefix="DynamicWiki portable ") as root:
    with zipfile.ZipFile(archive) as package:
        package.extractall(root)
        if not windows:
            for name in ("app/node", "dynamicwiki"):
                mode = package.getinfo(name).external_attr >> 16
                assert mode & 0o111
                Path(root, name).chmod(mode)

    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    env = dict(os.environ, DYNAMICWIKI_PORT=str(port))
    env.pop("DYNAMICWIKI_HOME", None)
    env.pop("NODE_PATH", None)
    env["PATH"] = os.path.join(os.environ["SystemRoot"], "System32") if windows else "/usr/bin:/bin"
    launcher = str(Path(root, "dynamicwiki.cmd" if windows else "dynamicwiki"))

    def cli(*args):
        return subprocess.check_output([launcher, *args], env=env, timeout=15, text=True)

    def api(route, data=None):
        body = json.dumps(data).encode() if data else None
        request = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/{route}", body,
            {"Authorization": "Bearer " + key, "Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=5) as response:
            return json.load(response)

    if not windows and os.getuid() != 0:
        locked = Path(root, "read-only")
        locked.mkdir(mode=0o500)
        result = subprocess.run([launcher, "start"], env=dict(env, DYNAMICWIKI_HOME=str(locked)),
                                capture_output=True, timeout=10)
        assert result.returncode != 0 and result.stderr

    for initial in (True, False):
        proc = subprocess.Popen([launcher, "start"], env=env, stdout=subprocess.PIPE, text=True)
        try:
            for attempt in range(50):
                if proc.poll() is not None:
                    raise RuntimeError("Portable process exited before startup")
                try:
                    with urllib.request.urlopen(f"http://127.0.0.1:{port}", timeout=1) as ui:
                        assert b'DynamicWiki' in ui.read()
                    break
                except urllib.error.URLError:
                    time.sleep(.1)
            else:
                raise RuntimeError("Startup timed out")
            proc.stdout.readline()
            key = proc.stdout.readline().strip().split("#")[1]
            assert json.loads(cli("status"))["worker"]
            if initial:
                api("setup", {"name": "Admin"})
                project = api("projects", {"name": "Example"})
            assert api("overview")["projects"] == [project]
            assert api("overview")["version"] == version
            sample = api("ado/test", {"auth": "demo"})
            groups = api("ado/resources", {"auth": "demo", "projectId": sample["projects"][0]["id"]})
            assert len(groups) == 4 and all(group["ok"] for group in groups)
            scope = {"auth": "demo", "localProjectId": project["id"], "projectId": sample["projects"][0]["id"],
                     "instanceId": sample["instanceId"], "accountId": sample["account"]["id"]}
            selected = [{"capability": group["capability"], "resourceId": group["items"][0]["id"]}
                        for group in groups]
            if initial:
                api("ado/selection/save", dict(scope, revision=None, selected=selected))
            for attempt in range(30):
                saved = api("ado/selection", scope)
                if saved["progress"]["state"] == "completed":
                    break
                time.sleep(.1)
            assert saved["progress"]["state"] == "completed" and saved["progress"]["processed"] == 4
            assert all(item in saved["selected"] for item in selected)
            assert len(saved["selected"]) == len(selected)
        finally:
            if proc.poll() is None:
                cli("stop")
            assert proc.wait(10) == 0
    assert json.loads(cli("doctor"))["database"] == "ok"
    print(platform, "ZIP checksum, UI, SQLite, four bindings, worker completion and restart OK")
