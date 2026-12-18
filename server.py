"""Command Center: a dependency-free dashboard server (Python standard library only).

python server.py --demo                  # serve sample-data/, no other service needed -> http://127.0.0.1:8700
python server.py --data ../automation/data
python server.py --host 0.0.0.0          # inside the container only; compose publishes it as 127.0.0.1:8700

GET  /                    the UI (?wall=1 = wall-screen layout)
GET  /api/state           every top-level *.json in the data dir merged into one object, plus _meta
GET  /api/brief/tts       today's brief as plain text for the Echo / Home Assistant
GET  /api/healthz         liveness
POST /api/lab/on|off[/tool]  leaves a command for the laptop's lab service, which asks for it (GET /api/lab) and answers with what runs (POST /api/lab/report)
GET  /guide               the owner's own lab guide (guide.html in the data dir), with a switch at everything that can be switched
GET  /api/switch          what can be switched on every machine, and whether it runs
POST /api/switch/HOST/on|off|restart/NAME  leaves a command for that machine's agent (switch/switchd.py), which reports and asks at POST /api/switch/report
POST /api/feed/soc|study   the laptop sends its security alerts in plain words, and the hunt of the day (same token)
POST /api/jobs/feed       the owner's own job app sends its newest jobs (needs JOB_FEED_TOKEN); the runner's job radar reads them
"""
import argparse
import base64
import datetime as dt
import functools
import hashlib
import hmac
import json
import mimetypes
import os
import pathlib
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

HERE = pathlib.Path(__file__).resolve().parent
STATIC = HERE / "static"
MAX_FILE = 2_000_000
CSP = ("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; "
       "base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
LAB_COOLDOWN_S = 2
LAB_STALE_S = 180               # no report for this long: the laptop is off
LAB_STATES = ("on", "off", "starting", "stopping")
TOOL_ID = re.compile(r"[a-z0-9-]{1,20}")
ITEM_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.@-]{0,63}")
SWITCH_TTL_S = 60               # an agent that did not ask within this time never gets the command
INLINE = re.compile(rb"<(style|script)>(.*?)</\1>", re.S)
MAX_FEED = 200_000
FEED_KEYS = ("title", "company", "location", "url", "found")


def resolve_relative(obj, now):
    """Demo data stays evergreen: any string like "@-3600" becomes an ISO time that many seconds before now."""
    if isinstance(obj, str) and obj.startswith("@-") and obj[2:].isdigit():
        return (now - dt.timedelta(seconds=int(obj[2:]))).isoformat(timespec="seconds")
    if isinstance(obj, list):
        return [resolve_relative(x, now) for x in obj]
    if isinstance(obj, dict):
        return {k: resolve_relative(v, now) for k, v in obj.items()}
    return obj


class App:
    def __init__(self, data_dir, demo=False, lab_token="", feed_token=""):
        self.data_dir, self.demo, self.lab_token, self.feed_token = pathlib.Path(data_dir), demo, lab_token, feed_token
        self.lab_override = None  # demo only: (state, until_ts)
        self.last_lab_cmd = 0.0
        self.lock = threading.Lock()
        self.hosts, self.orders = {}, {}  # memory only: the agents tell it again within seconds after a restart

    def state(self):
        now = dt.datetime.now().astimezone()
        out, files, errors = {}, {}, {}
        for f in sorted(self.data_dir.glob("*.json")):
            try:
                if f.stat().st_size > MAX_FILE:
                    raise ValueError("file too large")
                out[f.stem] = json.loads(f.read_text(encoding="utf-8"))
                files[f.stem] = f.stat().st_mtime
            except (OSError, ValueError) as e:
                errors[f.stem] = f"{type(e).__name__}: {e}"[:120]
        if self.demo:
            out = resolve_relative(out, now)
            ov = self.lab_override
            if ov and ov[1] > time.time():
                out.setdefault("lab", {})["state"] = ov[0]
            elif ov:
                self.lab_override = None
        lab = out.get("lab")
        if not self.demo and lab and "tools" in lab and now.timestamp() - files["lab"] > LAB_STALE_S:
            lab.update(state="offline", running=0, tools=[{**t, "state": "off", "note": ""} for t in lab["tools"]])
        out["_meta"] = {"generated": now.isoformat(timespec="seconds"), "demo": self.demo, "files": files, "errors": errors,
                        "lab_token_required": bool(self.lab_token), "guide": (self.data_dir / "guide.html").is_file()}
        return out

    def tts(self):
        b = self.state().get("brief") or {}
        return b.get("tts") or "No brief yet."

    def lab_command(self, action, token, tool=""):
        if action not in ("on", "off") or (tool and not TOOL_ID.fullmatch(tool)):
            return 404, {"error": "unknown action"}
        if self.lab_token and not hmac.compare_digest(token or "", self.lab_token):
            return 401, {"error": "token required"}
        with self.lock:
            if time.time() - self.last_lab_cmd < LAB_COOLDOWN_S:
                return 429, {"error": "wait a few seconds between lab commands"}
            self.last_lab_cmd = time.time()
            if not self.demo:
                new = {"id": time.time_ns() // 1_000_000, "action": action, "tool": tool, "ts": int(time.time())}
                self.drop("drop", "lab_commands.json", [*self.lab_commands(), new][-20:])
        if self.demo:
            self.lab_override = ("booting" if action == "on" else "stopping", time.time() + 15)
            return 202, {"ok": True, "demo": True, "note": "demo mode: nothing was sent"}
        return 202, {"ok": True, "queued": action}

    def lab_commands(self):
        try:
            return json.loads((self.data_dir / "drop" / "lab_commands.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return []

    # ---- switches: each machine's agent says every few seconds what it has and takes its commands along in the answer
    def switches(self):
        with self.lock:
            hosts = {h: {"age": round(time.monotonic() - at, 1), "items": items} for h, (at, items) in self.hosts.items()}
        try:
            f = self.data_dir / "lab.json"
            lab = {t["id"]: {"state": t["state"], "note": t["note"], "can": ["on", "off"], "needs": []} for t in json.loads(f.read_text(encoding="utf-8"))["tools"]}
            hosts["lab"] = {"age": 0 if time.time() - f.stat().st_mtime < LAB_STALE_S else LAB_STALE_S, "items": lab}
        except (OSError, ValueError, KeyError):
            pass
        return {"hosts": hosts}

    def switch_report(self, token, raw):
        if not self.feed_ok(token):
            return 401, {"error": "token required"}
        try:
            obj = json.loads(raw)
            items = {str(i["id"]): {"state": str(i["state"]), "note": str(i.get("note") or "")[:200], "can": [a for a in ("on", "off", "restart") if a in i["can"]],
                                    "needs": [str(n)[:64] for n in i.get("needs") or []][:20]} for i in obj["items"][:200]}
            host = str(obj["host"])
        except (ValueError, KeyError, TypeError, AttributeError):
            host, items = "", {}
        if not TOOL_ID.fullmatch(host) or host == "lab" or not all(ITEM_ID.fullmatch(i) for i in items):
            return 400, {"error": "a host and a list of items are needed"}
        with self.lock:
            self.hosts[host] = (time.monotonic(), items)
            orders = self.orders.pop(host, [])  # handed out once, so nothing happens twice after a restart
        return 200, {"commands": [{"id": i, "action": a} for at, a, i in orders if time.monotonic() - at < SWITCH_TTL_S]}

    def switch_command(self, host, action, item, token):
        if host == "lab":
            return self.lab_command(action, token, item)
        if not self.lab_token or not hmac.compare_digest((token or "").encode(), self.lab_token.encode()):  # these switches can turn a whole machine off: never without a token
            return 401, {"error": "token required"}
        with self.lock:
            known = self.hosts.get(host, (0, {}))[1].get(item)
            if not known or action not in known["can"]:
                return 404, {"error": "no such switch"}
            self.orders.setdefault(host, []).append((time.monotonic(), action, item))
            del self.orders[host][:-20]
        return 202, {"ok": True, "queued": action}

    def guide(self):
        """(page, its own CSP): the guide is one file with its style and script inside, so the CSP names exactly these two by their hash."""
        page = (self.data_dir / "guide.html").read_bytes()
        own = {b"style": "", b"script": ""}
        for tag, text in INLINE.findall(page):
            own[tag] += f" 'sha256-{base64.b64encode(hashlib.sha256(text).digest()).decode()}'"
        return page, CSP.replace("style-src 'self'", "style-src 'self'" + own[b"style"]).replace("script-src 'self'", "script-src 'self'" + own[b"script"])

    def feed_ok(self, token):
        return bool(self.feed_token) and hmac.compare_digest((token or "").encode(), self.feed_token.encode())

    def lab_report(self, token, raw):
        if not self.feed_ok(token):
            return 401, {"error": "token required"}
        try:
            rows = [{**{k: str(t.get(k) or "")[:200] for k in ("id", "name", "what", "state", "note", "url")}, "mem": float(t.get("mem") or 0)} for t in json.loads(raw)["tools"][:30]]
        except (ValueError, KeyError, TypeError, AttributeError):
            return 400, {"error": "a list of tools is needed"}
        rows = [r for r in rows if TOOL_ID.fullmatch(r["id"]) and r["state"] in LAB_STATES and (not r["url"] or r["url"].startswith("https://"))]  # no url: an app without a page, like Whisper
        states = {r["state"] for r in rows}
        state = "booting" if "starting" in states else "stopping" if "stopping" in states else "on" if "on" in states else "off"
        self.drop("", "lab.json", {"state": state, "running": sum(r["state"] == "on" for r in rows), "tools": rows, "updated": dt.datetime.now().astimezone().isoformat(timespec="seconds")})
        return 202, {"ok": True}

    def drop(self, folder, name, obj):
        d = self.data_dir / folder
        d.mkdir(exist_ok=True)
        tmp = d / f".{time.time_ns()}.tmp"
        tmp.write_text(json.dumps(obj), encoding="utf-8")
        os.replace(tmp, d / name)  # runner only reads *.json, so it never sees a half-written file

    def feed(self, name, token, raw):
        """Cards made on the laptop: the page shows every text as text and only opens http(s) links."""
        if not self.feed_ok(token):
            return 401, {"error": "token required"}
        try:
            obj = json.loads(raw)
        except ValueError:
            obj = None
        if name not in ("soc", "study") or not isinstance(obj, dict):
            return 400, {"error": "unknown card or not a JSON object"}
        self.drop("", f"{name}.json", {**obj, "updated": dt.datetime.now().astimezone().isoformat(timespec="seconds")})
        return 202, {"ok": True}

    def job_feed(self, token, raw):
        if not self.feed_ok(token):
            return 401, {"error": "token required"}
        try:
            rows = json.loads(raw)
        except ValueError:
            rows = None
        if not isinstance(rows, list):
            return 400, {"error": "a JSON list of jobs is needed"}
        jobs = [{**{k: str(j.get(k) or "")[:2000] for k in FEED_KEYS}, "fit": True} for j in rows[:100] if isinstance(j, dict)]
        self.drop("drop", "jobs_own-app.json", jobs)
        self.drop("commands", f"{time.time_ns()}.json", {"type": "jobs"})
        return 202, {"ok": True, "jobs": len(jobs)}


def make_handler(app, allowed_hosts):
    class Handler(BaseHTTPRequestHandler):
        server_version = "CommandCenter"
        sys_version = ""

        def log_message(self, fmt, *args):  # quiet; the container log is not an access log
            pass

        def host_ok(self):
            h = (self.headers.get("Host") or "").lower()
            host = h[1:h.index("]")] if h.startswith("[") and "]" in h else h.rsplit(":", 1)[0] if ":" in h else h
            return host in allowed_hosts or host.endswith(".ts.net")  # DNS-rebinding guard; tailscale serve sends the tailnet name

        def send(self, code, body, ctype="application/json; charset=utf-8", cache="no-store", csp=CSP):
            if isinstance(body, (dict, list)):
                body = json.dumps(body, ensure_ascii=False).encode()
            elif isinstance(body, str):
                body = body.encode()
            self.send_response(code)
            for k, v in (("Content-Type", ctype), ("Content-Length", str(len(body))), ("Cache-Control", cache), ("Content-Security-Policy", csp),
                         ("X-Content-Type-Options", "nosniff"), ("Referrer-Policy", "no-referrer"), ("X-Frame-Options", "DENY"),
                         ("Cross-Origin-Resource-Policy", "same-origin")):
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def do_HEAD(self):
            self.do_GET()

        def do_GET(self):
            if not self.host_ok():
                return self.send(403, {"error": "bad host"})
            path = urlsplit(self.path).path
            if path == "/api/state":
                return self.send(200, app.state())
            if path == "/api/brief/tts":
                return self.send(200, app.tts(), "text/plain; charset=utf-8")
            if path == "/api/healthz":
                return self.send(200, {"ok": True})
            if path == "/api/lab":
                return self.send(200, {"commands": app.lab_commands()})
            if path == "/api/switch":
                return self.send(200, app.switches())
            if path == "/guide" and (app.data_dir / "guide.html").is_file():
                page, csp = app.guide()
                return self.send(200, page, "text/html; charset=utf-8", "no-cache", csp)
            if path.startswith("/api/"):
                return self.send(404, {"error": "not found"})
            rel = "index.html" if path in ("/", "/index.html") else path.removeprefix("/static/") if path.startswith("/static/") else None
            f = (STATIC / rel).resolve() if rel else None
            if not f or STATIC.resolve() not in f.parents or not f.is_file():
                return self.send(404, {"error": "not found"})
            ctype = mimetypes.guess_type(f.name)[0] or "application/octet-stream"
            self.send(200, f.read_bytes(), ctype + ("; charset=utf-8" if ctype.startswith("text/") or ctype.endswith("javascript") else ""), "no-cache")

        def do_POST(self):
            if not self.host_ok():
                return self.send(403, {"error": "bad host"})
            path = urlsplit(self.path).path
            if path in ("/api/jobs/feed", "/api/lab/report", "/api/switch/report") or path.startswith("/api/feed/"):
                size = self.headers.get("Content-Length") or ""
                if not size.isdigit() or int(size) > MAX_FEED:
                    self.close_connection = True
                    return self.send(413, {"error": "too large"})
                take = {"/api/jobs/feed": app.job_feed, "/api/lab/report": app.lab_report, "/api/switch/report": app.switch_report}.get(path) or functools.partial(app.feed, path.rpartition("/")[2])
                return self.send(*take(self.headers.get("X-Feed-Token"), self.rfile.read(int(size))))
            if not path.startswith(("/api/lab/", "/api/switch/")):
                return self.send(404, {"error": "not found"})
            origin = self.headers.get("Origin")  # CSRF: a cross-site page cannot set this header or pass the Origin check
            if self.headers.get("X-Requested-With") != "command-center" or (origin and urlsplit(origin).netloc != self.headers.get("Host")):
                return self.send(403, {"error": "same-origin requests only"})
            token = self.headers.get("X-Lab-Token", "")
            if path.startswith("/api/switch/"):
                host, _, rest = path.removeprefix("/api/switch/").partition("/")
                action, _, item = rest.partition("/")
                return self.send(*app.switch_command(host, action, item, token))
            action, _, tool = path.removeprefix("/api/lab/").partition("/")
            self.send(*app.lab_command(action, token, tool))

    return Handler


def serve(app, host="127.0.0.1", port=8700, extra_hosts=()):
    allowed = {"127.0.0.1", "localhost", "::1", *[h.lower() for h in extra_hosts]}
    return ThreadingHTTPServer((host, port), make_handler(app, allowed))


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--demo", action="store_true", help="serve sample-data/ with evergreen timestamps")
    ap.add_argument("--data", default=os.environ.get("DATA_DIR", str(HERE.parent / "automation" / "data")))
    ap.add_argument("--host", default="127.0.0.1", help="bind address; keep 127.0.0.1 and publish with `tailscale serve`")
    ap.add_argument("--port", type=int, default=8700)
    ap.add_argument("--allow-host", action="append", default=[], help="extra Host header to accept (anything *.ts.net already works)")
    a = ap.parse_args()
    data = HERE / "sample-data" if a.demo else pathlib.Path(a.data)
    data.mkdir(parents=True, exist_ok=True)
    app = App(data, a.demo, os.environ.get("LAB_TOKEN", ""), os.environ.get("JOB_FEED_TOKEN", ""))
    srv = serve(app, a.host, a.port, a.allow_host)
    print(f"Command Center on http://{a.host}:{a.port}  data={data}  {'DEMO' if a.demo else ''}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
