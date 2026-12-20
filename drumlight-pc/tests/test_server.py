import http.client
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)

import server                                      # noqa: E402
from drumpc import library, omr                    # noqa: E402

DRUMS = """<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1">
<part-name>Drums</part-name></score-part></part-list><part id="P1"><measure number="1">
<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>
<clef><sign>percussion</sign></clef></attributes><sound tempo="120"/>
%s</measure></part></score-partwise>"""
NOTE = ('<note><unpitched><display-step>%s</display-step><display-octave>%d</display-octave></unpitched>'
        '<duration>1</duration><voice>1</voice><type>quarter</type></note>')
GROOVE = DRUMS % "".join(NOTE % p for p in [("F", 4), ("C", 5), ("F", 4), ("C", 5)])


class LibraryTest(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.lib = library.Library(self.d)

    def tearDown(self):
        shutil.rmtree(self.d)

    def test_pairs_and_status(self):
        self.lib.save_upload("Band - Song.mp3", b"ID3")
        self.assertEqual(self.lib.songs()[0]["status"], "no-sheet")
        self.lib.save_upload("Band - Song.musicxml", GROOVE.encode())
        s = self.lib.songs()[0]          # digital sheet: converts by itself
        self.assertEqual((s["artist"], s["title"], s["status"]), ("Band", "Song", "converting"))
        for _ in range(100):
            if self.lib.songs()[0]["status"] != "converting":
                break
            time.sleep(0.02)
        r = self.lib.chart("Band - Song")
        self.assertNotIn("error", r)
        self.assertEqual([n[1] for n in r["difficulties"]["expert"]], ["kick", "snare", "kick", "snare"])
        self.assertEqual(self.lib.songs()[0]["status"], "ready")

    def test_safe_names(self):
        self.assertEqual(library.safe_name("..\\..\\evil.mp3"), "evil.mp3")
        self.assertEqual(library.safe_name("a:b?.PDF"), "a_b_.pdf")
        with self.assertRaises(ValueError):
            library.safe_name("run.exe")

    def test_pdf_without_audiveris_fails_cleanly(self):
        self.lib.save_upload("X.mp3", b"ID3")
        self.lib.save_upload("X.pdf", b"%PDF-1.4")
        self.lib.audiveris_path = os.path.join(self.d, "missing.exe")
        old = omr.CANDIDATES
        omr.CANDIDATES = []
        try:
            r = self.lib.convert("X")
        finally:
            omr.CANDIDATES = old
        self.assertIn("Audiveris", r["error"])
        self.assertEqual(self.lib.songs()[0]["status"], "failed")

    def test_pdf_with_fake_omr(self):
        """Audiveris is replaced by a fake that writes a MusicXML file."""
        self.lib.save_upload("Y.mp3", b"ID3")
        self.lib.save_upload("Y.pdf", b"%PDF-1.4")

        def fake_run(exe, sheet, outdir, log_path, runner=None):
            os.makedirs(outdir, exist_ok=True)
            p = os.path.join(outdir, "Y.mxl.musicxml")
            with open(p, "w") as f:
                f.write(GROOVE)
            return [p]
        old_find, old_run = omr.find, omr.run
        omr.find, omr.run = (lambda c=None: "fake.exe"), fake_run
        try:
            r = self.lib.convert("Y")
        finally:
            omr.find, omr.run = old_find, old_run
        self.assertTrue(r.get("omr"))
        self.assertEqual(len(r["difficulties"]["expert"]), 4)

    def test_remap_changes_chart(self):
        self.lib.save_upload("R.mp3", b"ID3")
        self.lib.save_upload("R.musicxml", GROOVE.encode())
        r = self.lib.convert("R")
        self.assertEqual(r["sources"]["note at F4"], {"auto": "kick", "role": "kick", "count": 2})
        self.lib.set_remap("R", {"note at F4": "tom3", "note at C5": "", "bogus": "flute"})
        self.assertEqual(self.lib.get_remap("R")["bogus"], "")
        r = self.lib.convert("R")
        self.assertEqual([n[1] for n in r["difficulties"]["expert"]], ["tom3", "tom3"])
        self.assertEqual(r["sources"]["note at C5"]["role"], "")

    def test_sync_clamped(self):
        self.lib.save_upload("Z.mp3", b"ID3")
        self.assertEqual(self.lib.get_sync("Z"), {"offset": 0.0, "stretch": 1.0})
        self.lib.set_sync("Z", {"offset": 1.5, "stretch": 9})
        self.assertEqual(self.lib.get_sync("Z")["stretch"], 2.0)


class OmrRunnerTest(unittest.TestCase):
    def test_command_and_outputs(self):
        d = tempfile.mkdtemp()
        try:
            seen = {}

            def runner(cmd, **kw):
                seen["cmd"] = cmd
                for name in ("s.mvt2.mxl", "s.mvt1.mxl"):
                    open(os.path.join(cmd[cmd.index("-output") + 1], name), "w").close()

                class R:
                    returncode = 0
                    stdout = b"ok"
                return R()
            files = omr.run("A.exe", "s.pdf", os.path.join(d, "out"), os.path.join(d, "log.txt"), runner=runner)
            self.assertIn("-batch", seen["cmd"])
            self.assertTrue(any("drumNotation=true" in c for c in seen["cmd"]))
            self.assertEqual([os.path.basename(f) for f in files], ["s.mvt1.mxl", "s.mvt2.mxl"])
        finally:
            shutil.rmtree(d)


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.d = tempfile.mkdtemp()
        cls.lib = library.Library(cls.d)
        cls.cfg = server.Config(os.path.join(cls.d, "cfg.json"))
        handler = server.make_handler(cls.lib, cls.cfg, os.path.join(ROOT, "web"))
        cls.httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        shutil.rmtree(cls.d)

    def req(self, method, path, body=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"Host": "127.0.0.1:%d" % self.port}
        h.update(headers or {})
        c.request(method, path, body=body, headers=h)
        r = c.getresponse()
        data = r.read()
        c.close()
        return r, data

    def test_index_and_static(self):
        r, data = self.req("GET", "/")
        self.assertEqual(r.status, 200)
        self.assertIn(b"DrumLight", data)
        r, _ = self.req("GET", "/core.js")
        self.assertEqual(r.status, 200)
        r, _ = self.req("GET", "/../server.py")
        self.assertIn(r.status, (403, 404))

    def test_rejects_foreign_origin_and_host(self):
        r, _ = self.req("GET", "/api/songs", headers={"Origin": "https://evil.example"})
        self.assertEqual(r.status, 403)
        r, _ = self.req("GET", "/api/songs", headers={"Host": "evil.example"})
        self.assertEqual(r.status, 403)

    def test_upload_convert_chart_and_range(self):
        r, data = self.req("PUT", "/api/upload?name=" + "Up%20-%20Load.musicxml", body=GROOVE.encode())
        self.assertEqual(json.loads(data)["saved"], "Up - Load.musicxml")
        audio = bytes(range(256)) * 4
        self.req("PUT", "/api/upload?name=Up%20-%20Load.mp3", body=audio)
        r, _ = self.req("PUT", "/api/upload?name=bad.exe", body=b"MZ")
        self.assertEqual(r.status, 400)
        # chart is produced on demand for digital scores
        r, data = self.req("GET", "/api/song/Up%20-%20Load/chart")
        self.assertEqual(r.status, 200)
        self.assertEqual(len(json.loads(data)["difficulties"]["expert"]), 4)
        # byte ranges, for seeking in audio
        r, data = self.req("GET", "/media/Up%20-%20Load.mp3", headers={"Range": "bytes=10-19"})
        self.assertEqual(r.status, 206)
        self.assertEqual(data, audio[10:20])
        self.assertEqual(r.getheader("Content-Range"), "bytes 10-19/1024")
        r, data = self.req("GET", "/media/Up%20-%20Load.mp3", headers={"Range": "bytes=-4"})
        self.assertEqual(data, audio[-4:])
        r, data = self.req("GET", "/media/Up%20-%20Load.mp3")
        self.assertEqual((r.status, len(data)), (200, 1024))
        # sync round trip
        self.req("PUT", "/api/song/Up%20-%20Load/sync", body=b'{"offset": 0.25, "stretch": 1.01}')
        r, data = self.req("GET", "/api/song/Up%20-%20Load/sync")
        self.assertEqual(json.loads(data), {"offset": 0.25, "stretch": 1.01})

    def test_hidden_files_not_served(self):
        r, _ = self.req("GET", "/media/.drumlight")
        self.assertEqual(r.status, 404)


if __name__ == "__main__":
    unittest.main()
