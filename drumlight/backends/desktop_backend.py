"""Desktop (Windows/macOS/Linux) backend so you can develop in VS Code
without deploying to the phone every time.

* Audio: Kivy's SoundLoader. Install ffpyplayer for reliable seeking.
  Files Kivy can't play (e.g. .mid) fall back to a silent clock, so you
  can still play the chart.
* MIDI: mido + python-rtmidi if installed. Plug the DD-75 into the PC
  with the same USB-MIDI cable and it works here too.
* Keyboard: always on, see ui/game.py KEYMAP.
"""
from __future__ import annotations

import collections
import os
import time

NAME = "desktop"


def default_song_dirs():
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    home = os.path.expanduser("~")
    return [os.path.join(here, "assets", "songs"),
            os.path.join(home, "Music", "DrumLight")]


def has_all_files_access():
    return True


def request_storage():
    pass


def user_data_dir():
    d = os.path.join(os.path.expanduser("~"), ".drumlight")
    os.makedirs(d, exist_ok=True)
    return d


def keep_screen_on(on=True):
    pass


class AudioPlayer:
    supports_speed = False

    def __init__(self, paths):
        from kivy.core.audio import SoundLoader
        self.paths = list(paths)
        self.sounds = []
        for p in self.paths:
            s = None
            if not p.lower().endswith((".mid", ".midi")):
                try:
                    s = SoundLoader.load(p)
                except Exception:
                    s = None
            self.sounds.append(s)
        self.master = next((s for s in self.sounds if s), None)
        self.playing = False
        self._silent_t = 0.0          # used when nothing could be loaded
        self._silent_wall = None
        self.speed = 1.0

    @property
    def duration(self):
        lengths = [s.length for s in self.sounds if s and s.length]
        return max(lengths) if lengths else 0.0

    def position(self):
        if self.master:
            return self.master.get_pos()
        if self._silent_wall is None:
            return self._silent_t
        return self._silent_t + time.monotonic() - self._silent_wall

    def play(self):
        if self.master:
            pos = self.master.get_pos() if self.master.state == "play" else getattr(self, "_paused_at", 0.0)
            for s in self.sounds:
                if s:
                    s.play()
                    if pos > 0:
                        s.seek(pos)
        else:
            self._silent_wall = time.monotonic()
        self.playing = True

    def pause(self):
        if self.master:
            self._paused_at = self.master.get_pos()
            for s in self.sounds:
                if s:
                    s.stop()
        else:
            self._silent_t = self.position()
            self._silent_wall = None
        self.playing = False

    def seek(self, t):
        t = max(0.0, t)
        if self.master:
            self._paused_at = t
            if self.playing:
                for s in self.sounds:
                    if s:
                        s.seek(t)
        else:
            self._silent_t = t
            if self._silent_wall is not None:
                self._silent_wall = time.monotonic()

    def set_speed(self, speed):
        return False

    def set_volume(self, path, vol):
        for p, s in zip(self.paths, self.sounds):
            if p == path and s:
                s.volume = vol

    def tick(self):
        pass

    def release(self):
        for s in self.sounds:
            if s:
                s.stop()
                s.unload()
        self.sounds = []
        self.master = None


class MidiInput:
    def __init__(self):
        self.queue = collections.deque()
        self.ports = []
        self.status = "No MIDI (pip install python-rtmidi); keyboard active"
        try:
            import mido
            names = mido.get_input_names()
        except Exception as e:
            self.status = "MIDI unavailable (%s); keyboard active" % e.__class__.__name__
            return
        for n in names:
            try:
                self.ports.append(mido.open_input(n, callback=self._cb))
            except Exception:
                pass
        if self.ports:
            self.status = "Connected: " + ", ".join(p.name for p in self.ports)
        else:
            self.status = "No MIDI device found; keyboard active"

    def _cb(self, msg):
        ts = time.monotonic()
        if msg.type == "note_on" and msg.velocity > 0:
            self.queue.append(("note", msg.note, msg.velocity, ts))
        elif msg.type == "control_change":
            self.queue.append(("cc", msg.control, msg.value, ts))

    def devices(self):
        return [p.name for p in self.ports]

    def poll(self):
        out = []
        while self.queue:
            out.append(self.queue.popleft())
        return out

    def close(self):
        for p in self.ports:
            p.close()
