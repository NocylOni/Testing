"""A smooth song clock driven by a jittery audio position.

Android's MediaPlayer.getCurrentPosition() updates in coarse steps (10-100
ms depending on the phone). Drawing notes straight from it makes them
stutter. Instead we run our own clock off time.monotonic() and nudge it
toward the player's reported position, snapping only on big jumps (seek,
buffering hiccup).
"""
from __future__ import annotations

import time


class SongClock:
    SNAP = 0.080      # jump straight to the reported position beyond this
    PULL = 0.10       # fraction of the error corrected per update

    def __init__(self, now=time.monotonic):
        self.now = now
        self.speed = 1.0
        self.running = False
        self._base_song = 0.0
        self._base_wall = now()

    def time(self, at=None):
        """Song time (s) at wall time ``at`` (default: now)."""
        at = self.now() if at is None else at
        if not self.running:
            return self._base_song
        return self._base_song + (at - self._base_wall) * self.speed

    def set(self, song_t):
        self._base_song = song_t
        self._base_wall = self.now()

    def start(self):
        self.set(self.time())
        self.running = True

    def pause(self):
        self.set(self.time())
        self.running = False

    def set_speed(self, speed):
        self.set(self.time())
        self.speed = speed

    def sync(self, reported):
        """Feed the player's position (seconds)."""
        if reported is None:
            return
        err = reported - self.time()
        if abs(err) > self.SNAP:
            self.set(reported)
        else:
            self.set(self.time() + err * self.PULL)
