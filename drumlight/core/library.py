"""Find playable songs in folders.

What counts as a song
---------------------
1. A Clone Hero / Rock Band song folder: ``notes.mid`` + ``song.ini`` +
   audio stems (song.ogg, drums.ogg, guitar.ogg ...). Best quality: four
   human-made difficulties, and a separate drum stem you can mute.
2. ``My Song.mp3`` next to ``My Song.mid`` (any MIDI with a drum part).
3. ``My Song.mp3`` next to ``My Song.json`` (from tools/autochart.py).
4. A lone ``My Song.mid``: on Android the MIDI file itself is played as the
   backing track by the system synth, so it's always in sync.
"""
from __future__ import annotations

import configparser
import hashlib
import os
from dataclasses import dataclass, field

AUDIO_EXT = (".ogg", ".opus", ".mp3", ".wav", ".m4a", ".aac", ".flac")
CHART_EXT = (".mid", ".midi", ".json")
SKIP_DIRS = {"android", "data", "obb", "cache", "thumbnails", ".thumbnails"}
MAX_DEPTH = 5


@dataclass
class Song:
    title: str
    artist: str
    chart_path: str
    audio: list                       # paths, played together
    drum_stems: list = field(default_factory=list)   # subset of audio
    kind: str = "midi"                # rockband | midi | json | midi-only
    delay_ms: int = 0                 # from song.ini
    folder: str = ""

    @property
    def key(self):
        # Stable across rescans and folder moves within the same name.
        base = "%s|%s|%s" % (self.title, self.artist, os.path.basename(self.chart_path))
        return hashlib.sha1(base.encode("utf-8")).hexdigest()[:16]

    @property
    def has_drum_stem(self):
        return bool(self.drum_stems)


def _read_ini(path):
    cp = configparser.ConfigParser(strict=False, interpolation=None)
    try:
        with open(path, "r", encoding="utf-8-sig", errors="replace") as f:
            cp.read_string(f.read())
    except (OSError, configparser.Error):
        return {}
    for sec in cp.sections():
        if sec.lower() == "song":
            return {k.lower(): v for k, v in cp.items(sec)}
    return {}


def _rockband_song(folder, files):
    ini = _read_ini(os.path.join(folder, "song.ini")) if "song.ini" in files else {}
    audio, stems = [], []
    for f in sorted(files):
        low = f.lower()
        if low.endswith(AUDIO_EXT) and not low.startswith("preview"):
            p = os.path.join(folder, f)
            audio.append(p)
            if low.startswith("drums"):
                stems.append(p)
    if not audio:
        return None
    try:
        delay = int(float(ini.get("delay", 0) or 0))
    except ValueError:
        delay = 0
    return Song(title=ini.get("name") or os.path.basename(folder),
                artist=ini.get("artist", ""),
                chart_path=os.path.join(folder, [f for f in files if f.lower() == "notes.mid"][0]),
                audio=audio, drum_stems=stems, kind="rockband",
                delay_ms=delay, folder=folder)


def _split_title(stem):
    """'Artist - Title' -> (title, artist)."""
    if " - " in stem:
        a, t = stem.split(" - ", 1)
        return t.strip(), a.strip()
    return stem, ""


def scan_folder(folder, files):
    lower = {f.lower(): f for f in files}
    if "notes.mid" in lower:
        s = _rockband_song(folder, files)
        return [s] if s else []
    songs = []
    by_stem = {}
    for f in files:
        stem, ext = os.path.splitext(f)
        by_stem.setdefault(stem.lower(), {})[ext.lower()] = f
    for stem, exts in by_stem.items():
        audio = next((exts[e] for e in AUDIO_EXT if e in exts), None)
        chart = next((exts[e] for e in CHART_EXT if e in exts), None)
        if not chart:
            continue
        display = os.path.splitext(chart)[0]
        title, artist = _split_title(display)
        cpath = os.path.join(folder, chart)
        if chart.lower().endswith(".json"):
            audio = audio or _json_audio(cpath, folder)
            if not audio:
                continue
            songs.append(Song(title, artist, cpath, [os.path.join(folder, audio)],
                              kind="json", folder=folder))
        elif audio:
            songs.append(Song(title, artist, cpath, [os.path.join(folder, audio)],
                              kind="midi", folder=folder))
        else:
            songs.append(Song(title, artist, cpath, [cpath], kind="midi-only", folder=folder))
    return songs


def _json_audio(path, folder):
    import json
    try:
        with open(path, "r", encoding="utf-8") as f:
            a = json.load(f).get("audio")
    except (OSError, ValueError):
        return None
    if a and os.path.exists(os.path.join(folder, a)):
        return a
    return None


def scan(dirs):
    songs, seen = [], set()
    for root_dir in dirs:
        if not root_dir or not os.path.isdir(root_dir):
            continue
        base_depth = root_dir.rstrip(os.sep).count(os.sep)
        for folder, subdirs, files in os.walk(root_dir):
            depth = folder.count(os.sep) - base_depth
            subdirs[:] = [d for d in subdirs
                          if not d.startswith(".") and d.lower() not in SKIP_DIRS
                          and depth < MAX_DEPTH]
            real = os.path.realpath(folder)
            if real in seen:
                continue
            seen.add(real)
            try:
                songs.extend(scan_folder(folder, files))
            except Exception:   # one broken folder must not hide the rest
                continue
    songs.sort(key=lambda s: (s.artist.lower(), s.title.lower()))
    return songs
