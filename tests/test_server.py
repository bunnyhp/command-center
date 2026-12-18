import http.client
import json
import time
import os
import pathlib
import re
import sys
import tempfile
import threading
import unittest

HERE = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402


class Live(unittest.TestCase):
    """Starts the real server on a free port; every test talks to it over HTTP."""
    demo = True
    token = ""
    feed_token = ""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = pathlib.Path(self.tmp.name)
        if not self.demo:
            (self.data / "kev.json").write_text(json.dumps({"rows": [], "updated": "x"}))
            (self.data / "brief.json").write_text(json.dumps({"tts": "Good morning. Test."}))
            (self.data / "bad.json").write_text("{not json")
            (self.data / "notjson.txt").write_text("ignored")
        self.app = server.App(HERE / "sample-data" if self.demo else self.data, self.demo, self.token, self.feed_token)
        self.srv = server.serve(self.app, "127.0.0.1", 0)
        self.port = self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.addCleanup(self.srv.server_close)
        self.addCleanup(self.srv.shutdown)

    def req(self, method, path, headers=None, host=None, body=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        h = {"Host": host or f"127.0.0.1:{self.port}", **(headers or {})}
        c.request(method, path, body=body, headers=h)
        r = c.getresponse()
        body = r.read()
        c.close()
        return r, body

    def post_lab(self, action, extra=None):
        h = {"X-Requested-With": "command-center", **(extra or {})}
        r, b = self.req("POST", f"/api/lab/{action}", h)
        return r.status, json.loads(b)


class DemoTests(Live):
    def test_state_merges_all_sample_files_with_evergreen_times(self):
        r, b = self.req("GET", "/api/state")
        s = json.loads(b)
        self.assertEqual(r.status, 200)
        for k in ("kev", "brief", "jobs", "inbox", "markets", "weather", "youtube", "health", "infra", "network", "backups", "radar", "lab", "runner"):
            self.assertIn(k, s)
        self.assertTrue(s["_meta"]["demo"])
        self.assertRegex(s["kev"]["updated"], r"^\d{4}-\d\d-\d\dT")  # "@-1500" was resolved
        self.assertNotIn("@-", json.dumps(s))

    def test_security_headers(self):
        r, _ = self.req("GET", "/")
        self.assertIn("default-src 'none'", r.getheader("Content-Security-Policy"))
        self.assertNotIn("unsafe-inline", r.getheader("Content-Security-Policy"))
        self.assertEqual(r.getheader("X-Content-Type-Options"), "nosniff")
        self.assertEqual(r.getheader("X-Frame-Options"), "DENY")

    def test_static_files_and_content_types(self):
        for path, ctype in (("/", "text/html"), ("/static/app.js", "javascript"), ("/static/style.css", "text/css"), ("/static/base.css", "text/css"), ("/static/icons.js", "javascript"), ("/static/icons.svg", "image/svg+xml")):
            r, b = self.req("GET", path)
            self.assertEqual(r.status, 200, path)
            self.assertIn(ctype, r.getheader("Content-Type"))
            self.assertTrue(b)

    def test_path_traversal_and_unknown_paths(self):
        for p in ("/static/../server.py", "/static/%2e%2e/server.py", "/static/..%5cserver.py", "/server.py", "/api/nothing", "/static/"):
            r, _ = self.req("GET", p)
            self.assertEqual(r.status, 404, p)

    def test_host_header_guard(self):
        self.assertEqual(self.req("GET", "/api/state", host="evil.example")[0].status, 403)
        self.assertEqual(self.req("GET", "/api/state", host="apps.example.ts.net:8700")[0].status, 200)
        self.assertEqual(self.req("GET", "/api/state", host="localhost:8700")[0].status, 200)

    def test_tts_is_plain_text(self):
        r, b = self.req("GET", "/api/brief/tts")
        self.assertIn("text/plain", r.getheader("Content-Type"))
        self.assertTrue(b.decode().startswith("Good morning"))

    def test_lab_buttons_are_simulated_in_demo(self):
        code, body = self.post_lab("on")
        self.assertEqual((code, body["demo"]), (202, True))
        self.assertEqual(json.loads(self.req("GET", "/api/state")[1])["lab"]["state"], "booting")
        self.assertEqual(self.post_lab("off")[0], 429)  # cooldown
        self.assertFalse((HERE / "sample-data" / "commands").exists())  # nothing written to the sample folder


class RealModeTests(Live):
    demo = False

    def test_bad_json_is_reported_not_fatal(self):
        s = json.loads(self.req("GET", "/api/state")[1])
        self.assertIn("kev", s)
        self.assertNotIn("bad", s)
        self.assertIn("bad", s["_meta"]["errors"])
        self.assertNotIn("notjson", s)
        self.assertEqual(self.req("GET", "/api/brief/tts")[1].decode(), "Good morning. Test.")

    def test_lab_commands_wait_for_the_laptop(self):
        self.assertEqual(json.loads(self.req("GET", "/api/lab")[1]), {"commands": []})
        code, body = self.post_lab("on/wazuh")
        self.assertEqual((code, body["queued"]), (202, "on"))
        self.app.last_lab_cmd = 0
        self.assertEqual(self.post_lab("off")[0], 202)
        got = json.loads(self.req("GET", "/api/lab")[1])["commands"]
        self.assertEqual([(c["action"], c["tool"]) for c in got], [("on", "wazuh"), ("off", "")])
        self.assertEqual(list((self.data / "drop").glob(".*")), [])  # no temp file left behind

    def test_csrf_and_bad_actions(self):
        r, _ = self.req("POST", "/api/lab/on")  # no X-Requested-With
        self.assertEqual(r.status, 403)
        r, _ = self.req("POST", "/api/lab/on", {"X-Requested-With": "command-center", "Origin": "https://evil.example"})
        self.assertEqual(r.status, 403)
        self.assertEqual(self.post_lab("format")[0], 404)
        self.assertEqual(self.post_lab("on/..%2Fx")[0], 404)
        self.assertEqual(self.req("POST", "/api/state", {"X-Requested-With": "command-center"})[0].status, 404)
        self.assertFalse((self.data / "drop").exists())


class TokenTests(Live):
    demo = False
    token = "s3cret"

    def test_token_required(self):
        self.assertEqual(self.post_lab("on")[0], 401)
        self.assertEqual(self.post_lab("on", {"X-Lab-Token": "wrong"})[0], 401)
        self.assertEqual(self.post_lab("on", {"X-Lab-Token": "s3cret"})[0], 202)
        self.assertTrue(json.loads(self.req("GET", "/api/state")[1])["_meta"]["lab_token_required"])


class JobFeedTests(Live):
    demo = False
    feed_token = "feed"

    def send(self, body, token="feed"):
        return self.req("POST", "/api/jobs/feed", {"X-Feed-Token": token}, body=body)[0].status

    def test_cards_from_the_laptop(self):
        post = lambda path, body, token="feed": self.req("POST", "/api/feed/" + path, {"X-Feed-Token": token}, body=body)[0].status
        self.assertEqual([post("soc", b"{}", "no"), post("soc", b"[]"), post("kev", b"{}"), post("../x", b"{}"), post("soc", b'{"rows": []}')], [401, 400, 400, 400, 202])
        self.assertEqual(json.loads((self.data / "soc.json").read_text(encoding="utf-8"))["rows"], [])

    def test_feed_is_checked_and_stored_for_the_runner(self):
        job = {"title": "SOC Analyst", "company": "Acme", "location": "NY", "url": "https://a.example/1", "found": "2026-12-15T10:00:00", "notes": "private"}
        self.assertEqual(self.send(json.dumps([job, "junk"]), "wrong"), 401)
        self.assertEqual(self.send("{}"), 400)
        big = {"X-Feed-Token": "feed", "Content-Length": str(server.MAX_FEED + 1)}
        self.assertEqual(self.req("POST", "/api/jobs/feed", big)[0].status, 413)
        self.assertFalse((self.data / "drop").exists())
        self.assertEqual(self.send(json.dumps([job, "junk"])), 202)
        job.pop("notes")  # only the known fields are kept
        self.assertEqual(json.loads((self.data / "drop" / "jobs_own-app.json").read_text()), [{**job, "fit": True}])
        self.assertEqual([json.loads(f.read_text())["type"] for f in (self.data / "commands").glob("*.json")], ["jobs"])


class LabReportTests(Live):
    demo = False
    feed_token = "feed"

    def send(self, body, token="feed"):
        return self.req("POST", "/api/lab/report", {"X-Feed-Token": token}, body=json.dumps(body))[0].status

    def test_report_shows_up_and_goes_stale(self):
        row = {"id": "wazuh", "name": "Wazuh", "what": "w", "state": "on", "note": "", "url": "https://laptop.example.ts.net:5601/", "mem": 4}
        self.assertEqual(self.send({"tools": [row]}, "wrong"), 401)
        self.assertEqual(self.send({"tools": "x"}), 400)
        bad = [{**row, "id": "../x"}, {**row, "state": "boom"}, {**row, "url": "javascript:alert(1)"}]
        no_page = {**row, "id": "whisper", "state": "off", "url": None}
        self.assertEqual(self.send({"tools": [row, no_page, *bad]}), 202)
        lab = json.loads(self.req("GET", "/api/state")[1])["lab"]
        self.assertEqual((lab["state"], lab["running"], [t["id"] for t in lab["tools"]]), ("on", 1, ["wazuh", "whisper"]))
        old = time.time() - server.LAB_STALE_S - 5
        os.utime(self.data / "lab.json", (old, old))
        lab = json.loads(self.req("GET", "/api/state")[1])["lab"]
        self.assertEqual((lab["state"], lab["tools"][0]["state"]), ("offline", "off"))


class SwitchTests(Live):
    demo = False
    token = "lab"
    feed_token = "feed"

    def report(self, items, token="feed", host="pi"):
        r, b = self.req("POST", "/api/switch/report", {"X-Feed-Token": token}, body=json.dumps({"host": host, "items": items}))
        return r.status, json.loads(b)

    def press(self, path, **extra):
        return self.req("POST", "/api/switch/" + path, {"X-Requested-With": "command-center", "X-Lab-Token": "lab", **extra})[0].status

    def test_a_button_reaches_its_machine_once(self):
        kuma = {"id": "pi-kuma", "state": "on", "can": ["on", "off", "shell"], "needs": []}
        self.assertEqual(self.report([kuma], "wrong")[0], 401)
        for bad in ([{**kuma, "id": "../x"}], [{"id": "a"}], "x"):
            self.assertEqual(self.report(bad)[0], 400)
        self.assertEqual(self.report([kuma], host="lab")[0], 400)
        self.assertEqual(self.report([kuma]), (200, {"commands": []}))
        shown = json.loads(self.req("GET", "/api/switch")[1])["hosts"]["pi"]
        self.assertEqual((shown["items"]["pi-kuma"]["can"], shown["age"] < 5), (["on", "off"], True))
        self.assertEqual(self.press("pi/off/pi-kuma"), 202)
        self.assertEqual(self.report([kuma])[1], {"commands": [{"id": "pi-kuma", "action": "off"}]})
        self.assertEqual(self.report([kuma])[1], {"commands": []})  # handed out once

    def test_who_may_not_press(self):
        self.report([{"id": "machine", "state": "on", "can": ["off"]}])
        self.assertEqual(self.press("pi/off/machine", **{"X-Lab-Token": "no"}), 401)
        self.assertEqual(self.press("pi/off/machine", **{"X-Requested-With": "x"}), 403)
        self.assertEqual(self.press("pi/off/machine", Origin="https://evil.example"), 403)
        for path in ("pi/on/machine", "pi/off/other", "nas/off/machine", "pi/off", "pi/../off/machine"):
            self.assertEqual(self.press(path), 404, path)
        self.assertEqual(self.report([])[1], {"commands": []})

    def test_an_old_command_is_dropped(self):
        self.report([{"id": "machine", "state": "on", "can": ["off"]}])
        self.assertEqual(self.press("pi/off/machine"), 202)
        self.app.orders["pi"] = [(at - server.SWITCH_TTL_S - 1, a, i) for at, a, i in self.app.orders["pi"]]
        self.assertEqual(self.report([])[1], {"commands": []})

    def test_the_laptop_apps_are_a_machine_too(self):
        row = {"id": "wazuh", "name": "Wazuh", "what": "w", "state": "on", "note": "", "url": "", "mem": 4}
        self.req("POST", "/api/lab/report", {"X-Feed-Token": "feed"}, body=json.dumps({"tools": [row]}))
        self.assertEqual(json.loads(self.req("GET", "/api/switch")[1])["hosts"]["lab"]["items"]["wazuh"]["state"], "on")
        self.assertEqual(self.press("lab/off/wazuh"), 202)
        self.assertEqual([(c["action"], c["tool"]) for c in self.app.lab_commands()], [("off", "wazuh")])

    def test_the_guide_runs_only_its_own_script(self):
        self.assertEqual(self.req("GET", "/guide")[0].status, 404)
        (self.data / "guide.html").write_bytes(b"<style>a{}</style><script>1</script>")
        r, b = self.req("GET", "/guide")
        csp = r.getheader("Content-Security-Policy")
        self.assertEqual((r.status, csp.count("sha256-"), "unsafe-inline" in csp), (200, 2, False))
        self.assertIn("'sha256-a4ayc/80/OGda4BO/1o/V0etpOqiLx1JwB5S3beHW0s='", csp)  # the hash of "1"


class SwitchesNeedATokenTests(Live):
    demo = False
    feed_token = "feed"

    def test_without_a_lab_token_nothing_can_be_switched(self):
        self.req("POST", "/api/switch/report", {"X-Feed-Token": "feed"}, body=json.dumps({"host": "pi", "items": [{"id": "machine", "state": "on", "can": ["off"]}]}))
        self.assertEqual(self.req("POST", "/api/switch/pi/off/machine", {"X-Requested-With": "command-center"})[0].status, 401)


class NoFeedTokenTests(Live):
    demo = False

    def test_feed_is_off_without_a_token(self):
        self.assertEqual(self.req("POST", "/api/jobs/feed", {"X-Feed-Token": ""}, body="[]")[0].status, 401)


class StaticGuarantees(unittest.TestCase):
    """The UI must never put feed text through innerHTML or load anything from outside."""

    def setUp(self):
        self.js = "".join((HERE / "static" / f).read_text(encoding="utf-8") for f in ("app.js", "icons.js", "switch.js"))
        self.html = (HERE / "static" / "index.html").read_text(encoding="utf-8")
        self.css = "".join((HERE / "static" / f).read_text(encoding="utf-8") for f in ("base.css", "style.css"))

    def test_no_dangerous_sinks(self):
        code = re.sub(r"/\*.*?\*/", "", self.js, flags=re.S)  # the header comment mentions innerHTML on purpose
        for bad in ("innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function"):
            self.assertNotIn(bad, code, bad)

    def test_nothing_loaded_from_outside(self):
        for text in (self.js, self.html, self.css):
            self.assertIsNone(re.search(r"""(src|href)=["']https?://|url\(\s*["']?https?://|@import|fetch\(\s*["']https?://""", text))
        self.assertNotIn("<script>", self.html)  # no inline script: the CSP forbids it

    def test_every_icon_exists(self):
        have = set(re.findall(r'<symbol id="([^"]+)"', (HERE / "static" / "icons.svg").read_text(encoding="utf-8")))
        js = (HERE / "static" / "app.js").read_text(encoding="utf-8")
        icons = (HERE / "static" / "icons.js").read_text(encoding="utf-8")
        used = set(json.loads(icons[icons.index("{"):icons.rindex("}") + 1]).values()) | {"box"}
        used |= {a or b for a, b in re.findall(r"""\b(?:icon|pic|tile)\('([\w-]+)'|icon: '([\w-]+)'""", js)}
        self.assertGreater(len(used), 60)
        self.assertEqual(used - have, set())

    def test_sample_data_is_valid_and_generic(self):
        files = sorted((HERE / "sample-data").glob("*.json"))
        self.assertGreaterEqual(len(files), 14)
        for f in files:
            json.loads(f.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
