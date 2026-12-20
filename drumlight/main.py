"""DrumLight: a rhythm game for the Yamaha DD-75 (or any MIDI drum kit).

Run on the desktop:   python main.py
Build for Android:    see README.md (buildozer / GitHub Actions)

Desktop keyboard (to test without the kit):
    Q W E R T Y  -> the six upper pads, left to right
    F  J         -> big left / big right pad
    V  SPACE     -> hi-hat pedal / kick pedal
    P            -> pause, Left/Right arrows -> -5 s / +5 s
"""
from __future__ import annotations

import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from kivy.app import App
from kivy.clock import Clock
from kivy.core.window import Window
from kivy.uix.screenmanager import ScreenManager, NoTransition

from backends import get_backend
from core import library
from core.config import Settings
from ui.screens import (GameScreen, LearnScreen, LibraryScreen, MappingScreen,
                        ResultsScreen, SettingsScreen, SongScreen, alert)

KEYMAP = {
    "q": "p1", "w": "p2", "e": "p3", "r": "p4", "t": "p5", "y": "p6",
    "f": "p7", "j": "p8", "v": "hhpedal", "space": "kick",
}
SPECIAL_KEYS = {32: "space", 276: "left", 275: "right"}


class DrumLightApp(App):
    title = "DrumLight"

    def build(self):
        self.backend = get_backend()
        self.settings = Settings(os.path.join(self.backend.user_data_dir(), "settings.json"))
        try:
            self.midi = self.backend.MidiInput()
        except Exception as e:      # no MIDI service, missing rtmidi, ...
            print("MIDI init failed:", e)
            self.midi = None
        self._cc_last = {}
        self.songs = []

        self.sm = ScreenManager(transition=NoTransition())
        for cls, name in [(LibraryScreen, "library"), (SongScreen, "song"),
                          (GameScreen, "game"), (ResultsScreen, "results"),
                          (SettingsScreen, "settings"), (LearnScreen, "learn"),
                          (MappingScreen, "mapping")]:
            self.sm.add_widget(cls(name=name))

        Window.bind(on_key_down=self._on_key)
        Clock.schedule_interval(self._poll_midi, 0)
        self.rescan()
        return self.sm

    def on_start(self):
        if not self.backend.has_all_files_access() and not self.songs:
            alert("Song files",
                  "To find your songs outside the app folder, Android needs\n"
                  "'All files access'. Open Settings and tap 'Allow reading song files'.")

    # ------------------------------------------------------------ navigation
    def go(self, name):
        self.sm.current = name

    def song_dirs(self):
        seen, out = set(), []
        for d in self.settings["song_dirs"] + self.backend.default_song_dirs():
            if d not in seen:
                seen.add(d)
                out.append(d)
        return out

    def rescan(self):
        self.songs = library.scan(self.song_dirs())

    def open_song(self, idx):
        self.sm.get_screen("song").load(self.songs[idx])
        self.go("song")

    def start_game(self, song, chart, diff, speed, drum_stem_on):
        game = self.sm.get_screen("game")
        try:
            game.setup(song, chart, diff, speed, drum_stem_on)
        except Exception as e:
            alert("Can't play this song", str(e))
            return
        self.go("game")

    def show_results(self, song, diff, judge, speed):
        self.sm.get_screen("results").show(song, diff, judge, speed)
        self.go("results")

    # ------------------------------------------------------------ input
    def _poll_midi(self, dt):
        if not self.midi:
            return
        screen = self.sm.current_screen
        handler = getattr(screen, "on_midi", None)
        thr = self.settings["velocity_threshold"]
        for kind, number, value, ts in self.midi.poll():
            pad = None
            if kind == "note":
                if value < thr:
                    continue
                pad = self.settings.pad_for_midi("note", number)
            else:
                # A CC only counts as a hit on its rising edge past 64,
                # e.g. a hi-hat pedal sending CC4 0..127.
                prev = self._cc_last.get(number, 0)
                self._cc_last[number] = value
                if not (prev < 64 <= value):
                    continue
                pad = self.settings.pad_for_midi("cc", number)
            if handler:
                handler(kind, number, value, ts, pad)

    def _on_key(self, window, key, scancode, codepoint, modifiers):
        screen = self.sm.current_screen
        name = SPECIAL_KEYS.get(key) or (codepoint or "").lower()
        if screen.name == "game":
            if name == "p":
                screen.toggle()
                return True
            if name == "left":
                screen.seek_rel(-5)
                return True
            if name == "right":
                screen.seek_rel(5)
                return True
        if key == 27 and screen.name != "library":   # Esc / Android back
            back = {"song": "library", "game": "song", "results": "library",
                    "settings": "library", "learn": "settings", "mapping": "settings"}
            self.go(back.get(screen.name, "library"))
            return True
        pad = KEYMAP.get(name)
        if pad and hasattr(screen, "on_pad"):
            screen.on_pad(pad, time.monotonic())
            return True
        return False

    # ------------------------------------------------------------ lifecycle
    def on_pause(self):
        if self.sm.current == "game":
            self.sm.current_screen.pause()
        return True

    def on_stop(self):
        if self.midi:
            self.midi.close()


if __name__ == "__main__":
    DrumLightApp().run()
