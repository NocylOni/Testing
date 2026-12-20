"""DrumLight for Windows: a local server + browser UI.

Double-click DrumLight.exe (or run ``python server.py``). It serves the app
at http://127.0.0.1:8765 and opens it in your browser. Use Chrome or Edge:
they can read the DD-75 over USB-MIDI (Web MIDI).

Only your own computer can connect (it listens on 127.0.0.1).
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import sys
import threading
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from drumpc import omr                      # noqa: E402
from drumpc.library import Library         # noqa: E402

VERSION = "0.2.0"
MAX_UPLOAD = 300 * 1024 * 1024

mimetypes.add_type("audio/mpeg", ".mp3")
mimetypes.add_type("audio/ogg", ".ogg")
mimetypes.add_type("audio/ogg", ".opus")
mimetypes.add_type("audio/flac", ".flac")
mimetypes.add_type("audio/mp4", ".m4a")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("application/vnd.recordare.musicxml+xml", ".musicxml")


def base_dir():
    """Folder next to the .exe when frozen, else this file's folder."""
    if getattr(sys, "frozen", False):
        return os.path.dirname(sys.executable)
    return HERE


def web_dir():
    if getattr(sys, "frozen", False):
        return os.path.join(sys._MEIPASS, "web")          # PyInstaller bundle
    return os.path.join(HERE, "web")


class Config:
    def __init__(self, path):
        self.path = path
        self.data = {}
        try:
            with open(path, "r", encoding="utf-8") as f:
                self.data = json.load(f)
        except (OSError, ValueError):
            pass

    def save(self):
        with open(self.path, "w", encoding="utf-8") as f:
            json.dump(self.data, f, indent=1)


def make_handler(lib, cfg, web):
    class Handler(BaseHTTPRequestHandler):
        server_version = "DrumLight/" + VERSION

        def log_message(self, fmt, *args):      # keep the console quiet
            if os.environ.get("DRUMLIGHT_DEBUG"):
                super().log_message(fmt, *args)

        # ---------------------------------------------------- helpers
        def _json(self, obj, code=200):
            body = json.dumps(obj).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _file(self, path):
            if not path or not os.path.isfile(path):
                return self._json({"error": "not found"}, 404)
            ctype = mimetypes.guess_type(path)[0] or "application/octet-stream"
            size = os.path.getsize(path)
            start, end = 0, size - 1
            # Range requests: browsers need them to seek inside audio files.
            rng = self.headers.get("Range", "")
            m = re.match(r"bytes=(\d*)-(\d*)$", rng.strip())
            partial = bool(m and (m.group(1) or m.group(2)) and size)
            if partial:
                if m.group(1):
                    start = int(m.group(1))
                    if m.group(2):
                        end = min(int(m.group(2)), size - 1)
                else:                                   # suffix: last N bytes
                    start = max(0, size - int(m.group(2)))
                if start > end:
                    self.send_response(416)
                    self.send_header("Content-Range", "bytes */%d" % size)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
            self.send_response(206 if partial else 200)
            self.send_header("Content-Type", ctype)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(end - start + 1))
            if partial:
                self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            with open(path, "rb") as f:
                f.seek(start)
                left = end - start + 1
                while left > 0:
                    chunk = f.read(min(1 << 16, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)

        def _body(self):
            n = int(self.headers.get("Content-Length") or 0)
            if n > MAX_UPLOAD:
                raise ValueError("File too large")
            return self.rfile.read(n) if n else b""

        def _local_only(self):
            # Refuse requests a web page on another site could forge.
            host = (self.headers.get("Host") or "").split(":")[0]
            origin = self.headers.get("Origin")
            if host not in ("127.0.0.1", "localhost"):
                return False
            if origin and urllib.parse.urlparse(origin).hostname not in ("127.0.0.1", "localhost"):
                return False
            return True

        def _route(self):
            u = urllib.parse.urlparse(self.path)
            parts = [urllib.parse.unquote(p) for p in u.path.split("/") if p]
            return parts, urllib.parse.parse_qs(u.query)

        # ---------------------------------------------------- GET
        def do_GET(self):
            if not self._local_only():
                return self._json({"error": "forbidden"}, 403)
            parts, q = self._route()
            try:
                if not parts:
                    return self._file(os.path.join(web, "index.html"))
                if parts[0] == "api":
                    return self._api_get(parts[1:], q)
                if parts[0] == "media" and len(parts) == 2:
                    return self._file(lib.file_path(parts[1]))
                # static web files
                p = os.path.normpath(os.path.join(web, *parts))
                if not p.startswith(os.path.normpath(web)):
                    return self._json({"error": "forbidden"}, 403)
                return self._file(p)
            except (ConnectionError, BrokenPipeError):
                pass

        def _api_get(self, parts, q):
            if parts == ["status"]:
                return self._json({"version": VERSION, "songs_dir": lib.dir,
                                   "audiveris": omr.find(cfg.data.get("audiveris_path")),
                                   "audiveris_path": cfg.data.get("audiveris_path", "")})
            if parts == ["songs"]:
                return self._json(lib.songs())
            if len(parts) == 3 and parts[0] == "song":
                stem, what = parts[1], parts[2]
                if what == "chart":
                    try:
                        c = lib.chart(stem)
                    except KeyError:
                        return self._json({"error": "no such song"}, 404)
                    if c is None:
                        return self._json({"error": "not converted yet"}, 409)
                    return self._json(c)
                if what == "sync":
                    return self._json(lib.get_sync(stem))
                if what == "remap":
                    return self._json(lib.get_remap(stem))
                if what == "log":
                    p = os.path.join(lib.work, stem + ".omr.log")
                    return self._file(p)
            return self._json({"error": "unknown endpoint"}, 404)

        # ---------------------------------------------------- PUT / POST
        def do_PUT(self):
            if not self._local_only():
                return self._json({"error": "forbidden"}, 403)
            parts, q = self._route()
            try:
                if parts == ["api", "upload"]:
                    name = (q.get("name") or [""])[0]
                    saved = lib.save_upload(name, self._body())
                    return self._json({"saved": saved})
                if len(parts) == 4 and parts[:2] == ["api", "song"] and parts[3] == "sync":
                    data = json.loads(self._body() or b"{}")
                    return self._json(lib.set_sync(parts[2], data))
                if len(parts) == 4 and parts[:2] == ["api", "song"] and parts[3] == "remap":
                    data = json.loads(self._body() or b"{}")
                    saved = lib.set_remap(parts[2], data)
                    lib.convert_async(parts[2])
                    return self._json(saved)
            except ValueError as e:
                return self._json({"error": str(e)}, 400)
            return self._json({"error": "unknown endpoint"}, 404)

        def do_POST(self):
            if not self._local_only():
                return self._json({"error": "forbidden"}, 403)
            parts, q = self._route()
            if len(parts) == 4 and parts[:2] == ["api", "song"] and parts[3] == "convert":
                started = lib.convert_async(parts[2])
                return self._json({"started": started}, 202)
            if parts == ["api", "settings"]:
                try:
                    data = json.loads(self._body() or b"{}")
                except ValueError:
                    return self._json({"error": "bad json"}, 400)
                if "audiveris_path" in data:
                    cfg.data["audiveris_path"] = str(data["audiveris_path"]).strip().strip('"')
                    lib.audiveris_path = cfg.data["audiveris_path"] or None
                    cfg.save()
                return self._json({"ok": True, "audiveris": omr.find(lib.audiveris_path)})
            if parts == ["api", "open-folder"]:
                if hasattr(os, "startfile"):
                    os.startfile(lib.dir)          # Windows Explorer
                    return self._json({"ok": True})
                return self._json({"ok": False, "path": lib.dir})
            return self._json({"error": "unknown endpoint"}, 404)

    return Handler


def serve(port, songs_dir, open_browser=True):
    cfg = Config(os.path.join(base_dir(), "drumlight-config.json"))
    os.makedirs(songs_dir, exist_ok=True)
    lib = Library(songs_dir, cfg.data.get("audiveris_path") or None)
    handler = make_handler(lib, cfg, web_dir())
    httpd = None
    for p in range(port, port + 20):
        try:
            httpd = ThreadingHTTPServer(("127.0.0.1", p), handler)
            break
        except OSError:
            continue
    if httpd is None:
        raise SystemExit("No free port found")
    url = "http://127.0.0.1:%d/" % httpd.server_address[1]
    print("DrumLight %s running at %s" % (VERSION, url))
    print("Songs folder: %s" % songs_dir)
    print("Close this window to quit.")
    if open_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    return httpd


def main(argv=None):
    ap = argparse.ArgumentParser(description="DrumLight local server")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--songs", default=os.path.join(base_dir(), "songs"))
    ap.add_argument("--no-browser", action="store_true")
    a = ap.parse_args(argv)
    serve(a.port, os.path.abspath(a.songs), not a.no_browser)


if __name__ == "__main__":
    main()
