"""The songs folder: pairs audio with sheets, converts sheets to charts.

    songs/
      Artist - Title.mp3          the music you play along to
      Artist - Title.pdf          the drum sheet (read with Audiveris)
      Artist - Title.musicxml     optional: a digital score (beats the PDF)
      .drumlight/                 generated: charts, sync, OMR output, logs

Pairing is by file name: everything before the extension must match.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time

from drumpc import musicxml, omr
from drumpc.chart import DIFFICULTIES, Note, load_midi

AUDIO_EXT = (".mp3", ".ogg", ".wav", ".m4a", ".flac", ".opus", ".aac")
SHEET_EXT = (".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff")
SCORE_EXT = (".musicxml", ".mxl", ".xml", ".mid", ".midi")
ALLOWED_EXT = AUDIO_EXT + SHEET_EXT + SCORE_EXT
CHART_VERSION = 3          # bump to re-convert old charts


def safe_name(name):
    """A file name that can't escape the songs folder."""
    name = os.path.basename(name.replace("\\", "/")).strip()
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name)
    name = name.lstrip(".") or "song"
    stem, ext = os.path.splitext(name)
    if ext.lower() not in ALLOWED_EXT:
        raise ValueError("Unsupported file type: %s" % (ext or name))
    return stem[:150] + ext.lower()


class Library:
    def __init__(self, songs_dir, audiveris_path=None):
        self.dir = os.path.abspath(songs_dir)
        self.work = os.path.join(self.dir, ".drumlight")
        os.makedirs(self.work, exist_ok=True)
        self.audiveris_path = audiveris_path
        self.jobs = {}                    # stem -> "converting"
        self.lock = threading.Lock()
        self.omr_lock = threading.Lock()  # one Audiveris at a time

    # ------------------------------------------------------------ listing
    def _groups(self):
        groups = {}
        for f in sorted(os.listdir(self.dir)):
            p = os.path.join(self.dir, f)
            if f.startswith(".") or not os.path.isfile(p):
                continue
            stem, ext = os.path.splitext(f)
            ext = ext.lower()
            g = groups.setdefault(stem, {"audio": None, "sheet": None, "score": None})
            if ext in AUDIO_EXT and not g["audio"]:
                g["audio"] = f
            elif ext in SHEET_EXT and not g["sheet"]:
                g["sheet"] = f
            elif ext in SCORE_EXT and not g["score"]:
                g["score"] = f
        return groups

    def _paths(self, stem):
        return (os.path.join(self.work, stem + ".chart.json"),
                os.path.join(self.work, stem + ".sync.json"),
                os.path.join(self.work, "omr", stem))

    def songs(self):
        out = []
        for stem, g in self._groups().items():
            if not (g["audio"] or g["sheet"] or g["score"]):
                continue
            chart_p, sync_p, _ = self._paths(stem)
            title, artist = stem, ""
            if " - " in stem:
                artist, title = stem.split(" - ", 1)
            entry = dict(id=stem, title=title.strip(), artist=artist.strip(),
                         audio=g["audio"], sheet=g["sheet"], score=g["score"],
                         synced=os.path.exists(sync_p))
            entry.update(self._state(stem, g, chart_p))
            if entry["status"] == "needs-convert" and self._auto_ok(g):
                self.convert_async(stem)
                entry.update(status="converting", message="Reading the sheet…")
            out.append(entry)
        out.sort(key=lambda s: (s["artist"].lower(), s["title"].lower()))
        return out

    def _auto_ok(self, g):
        """Convert without being asked? Digital sheets always; PDFs when
        Audiveris is installed (they queue up, one at a time)."""
        src = (self._source(g) or "").lower()
        return bool(g["audio"]) and (src.endswith(SCORE_EXT) or bool(omr.find(self.audiveris_path)))

    def _source(self, g):
        return g["score"] or g["sheet"]

    def _state(self, stem, g, chart_p):
        if self.jobs.get(stem) == "converting":
            return dict(status="converting", message="Reading the sheet…")
        src = self._source(g)
        if not g["audio"]:
            return dict(status="no-audio", message="Add the song's audio file (MP3)")
        if not src:
            return dict(status="no-sheet", message="Add the drum sheet (PDF or MusicXML)")
        if os.path.exists(chart_p):
            try:
                with open(chart_p, "r", encoding="utf-8") as f:
                    c = json.load(f)
            except (OSError, ValueError):
                c = {}
            fresh = (c.get("version") == CHART_VERSION and c.get("source") == src
                     and os.path.getmtime(chart_p) >= os.path.getmtime(os.path.join(self.dir, src)))
            if fresh and c.get("error"):
                return dict(status="failed", message=c["error"])
            if fresh:
                n = len(c.get("difficulties", {}).get("expert", []))
                warn = "; ".join(c.get("warnings", [])[:2])
                msg = "%d notes" % n + ("" if c.get("tempo_found") else " · no tempo on sheet, sync it")
                return dict(status="ready", message=msg + (" · " + warn if warn else ""),
                            notes=n)
        return dict(status="needs-convert",
                    message="Ready to convert" if src.lower().endswith(SCORE_EXT)
                    else "Ready to read the PDF (Audiveris)")

    # ------------------------------------------------------------ files
    def save_upload(self, filename, data):
        name = safe_name(filename)
        path = os.path.join(self.dir, name)
        tmp = path + ".part"
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
        return name

    def file_path(self, name):
        name = os.path.basename(name)
        p = os.path.join(self.dir, name)
        if os.path.isfile(p) and not name.startswith("."):
            return p
        return None

    # ------------------------------------------------------------ convert
    def convert_async(self, stem):
        with self.lock:
            if self.jobs.get(stem) == "converting":
                return False
            self.jobs[stem] = "converting"
        threading.Thread(target=self._convert_job, args=(stem,), daemon=True).start()
        return True

    def _convert_job(self, stem):
        try:
            self.convert(stem)
        finally:
            with self.lock:
                self.jobs.pop(stem, None)

    def convert(self, stem):
        g = self._groups().get(stem)
        if not g:
            raise KeyError(stem)
        chart_p, _, omr_dir = self._paths(stem)
        src = self._source(g)
        result = dict(version=CHART_VERSION, source=src, title=stem, warnings=[])
        try:
            if not src:
                raise ValueError("No sheet or score for this song")
            path = os.path.join(self.dir, src)
            if src.lower().endswith((".mid", ".midi")):
                ch = load_midi(path)
                notes = ch.notes["expert"]
                result.update(bpm=round(60.0 / ch.beat, 2), tempo_found=True, measures=[])
            elif src.lower().endswith(SCORE_EXT):
                sc = musicxml.parse(path, remap=self.get_remap(stem))
                notes, result = self._from_score([sc], result)
            else:
                exe = omr.find(self.audiveris_path)
                with self.omr_lock:
                    files = omr.run(exe, path, omr_dir,
                                    log_path=os.path.join(self.work, stem + ".omr.log"))
                scores = []
                for f in files:
                    try:
                        scores.append(musicxml.parse(f, remap=self.get_remap(stem)))
                    except ValueError as e:
                        result["warnings"].append("%s: %s" % (os.path.basename(f), e))
                if not scores:
                    raise ValueError("Audiveris read the PDF but found no drum notes. "
                                     + " ".join(result["warnings"][:1]))
                notes, result = self._from_score(scores, result)
                result["omr"] = True
            beat = 60.0 / (result.get("bpm") or 120)
            ch_notes = sorted(notes)
            from drumpc.difficulty import generate
            result["difficulties"] = {
                d: [[round(n.time, 4), n.role, n.velocity] for n in generate(ch_notes, d, beat)]
                for d in DIFFICULTIES}
        except (ValueError, omr.OmrError, OSError, KeyError) as e:
            result["error"] = str(e)
        except Exception as e:                      # keep the server alive
            result["error"] = "Conversion crashed: %s: %s" % (e.__class__.__name__, e)
        result["converted_at"] = time.time()
        tmp = chart_p + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(result, f)
        os.replace(tmp, chart_p)
        return result

    @staticmethod
    def _from_score(scores, result):
        notes, measures = [], []
        t0 = 0.0
        for sc in scores:               # movements play back to back
            notes += [Note(n.time + t0, n.role, n.velocity) for n in sc.notes]
            measures += [t + t0 for t in sc.measure_times]
            last_bar = sc.measure_times[-1] if sc.measure_times else 0.0
            t0 += max(last_bar + 60.0 / sc.bpm * 4, sc.notes[-1].time + 0.5)
            result["warnings"] += sc.warnings
            srcs = result.setdefault("sources", {})
            for label, info in sc.sources.items():
                cur = srcs.setdefault(label, dict(info, count=0))
                cur["count"] += info["count"]
        first = scores[0]
        result.update(bpm=round(first.bpm, 2), tempo_found=first.tempo_found,
                      measures=[round(t, 4) for t in measures],
                      title=first.title or result["title"])
        return notes, result

    def chart(self, stem):
        chart_p, _, _ = self._paths(stem)
        g = self._groups().get(stem)
        if not g:
            raise KeyError(stem)
        st = self._state(stem, g, chart_p)
        if st["status"] == "needs-convert" and (self._source(g) or "").lower().endswith(SCORE_EXT):
            self.convert(stem)          # digital scores convert in a blink
        if not os.path.exists(chart_p):
            return None
        with open(chart_p, "r", encoding="utf-8") as f:
            return json.load(f)

    # ------------------------------------------------------------ sync
    def _remap_path(self, stem):
        return os.path.join(self.work, stem + ".remap.json")

    def get_remap(self, stem):
        """{source label: role or ""}: the player's corrections to the sheet reading."""
        try:
            with open(self._remap_path(stem), "r", encoding="utf-8") as f:
                data = json.load(f)
            return {str(k): str(v) for k, v in data.items()} if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def set_remap(self, stem, data):
        from drumpc.chart import ROLES
        if not isinstance(data, dict):
            raise ValueError("expected an object")
        clean = {str(k)[:200]: (v if v in ROLES else "") for k, v in data.items()}
        with open(self._remap_path(stem), "w", encoding="utf-8") as f:
            json.dump(clean, f, indent=1)
        return clean

    def get_sync(self, stem):
        _, sync_p, _ = self._paths(stem)
        try:
            with open(sync_p, "r", encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return {"offset": 0.0, "stretch": 1.0}

    def set_sync(self, stem, data):
        _, sync_p, _ = self._paths(stem)
        clean = {"offset": float(data.get("offset", 0.0)),
                 "stretch": min(2.0, max(0.5, float(data.get("stretch", 1.0))))}
        with open(sync_p, "w", encoding="utf-8") as f:
            json.dump(clean, f)
        return clean
