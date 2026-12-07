"""Android: MediaPlayer for audio, android.media.midi (via MidiBridge.java)
for the drums, and storage permissions."""
from __future__ import annotations

import os
import time

from jnius import autoclass

PythonActivity = autoclass("org.kivy.android.PythonActivity")
MediaPlayer = autoclass("android.media.MediaPlayer")
BuildVersion = autoclass("android.os.Build$VERSION")
Environment = autoclass("android.os.Environment")

SDK = BuildVersion.SDK_INT
NAME = "android"


def activity():
    return PythonActivity.mActivity


# ---------------------------------------------------------------- storage

def default_song_dirs():
    ext = Environment.getExternalStorageDirectory().getAbsolutePath()
    app_dir = activity().getExternalFilesDir(None)
    dirs = [os.path.join(ext, "DrumLight"), os.path.join(ext, "Music"),
            os.path.join(ext, "Download")]
    if app_dir is not None:
        dirs.insert(0, os.path.join(app_dir.getAbsolutePath(), "songs"))
    return dirs


def has_all_files_access():
    if SDK >= 30:
        return bool(Environment.isExternalStorageManager())
    return True


def request_storage():
    """Ask for what's needed to read songs anywhere in shared storage.

    Android 11+ only lets apps read non-media files (.mid, .ini, .json)
    outside their own folder with "All files access". Audio alone would
    need READ_MEDIA_AUDIO, but charts are not audio, so we ask for the
    broad one and explain why in the UI.
    """
    if SDK >= 30:
        if not Environment.isExternalStorageManager():
            Intent = autoclass("android.content.Intent")
            Settings = autoclass("android.provider.Settings")
            Uri = autoclass("android.net.Uri")
            intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION)
            intent.setData(Uri.parse("package:" + activity().getPackageName()))
            activity().startActivity(intent)
    else:
        from android.permissions import request_permissions, Permission
        request_permissions([Permission.READ_EXTERNAL_STORAGE])


def user_data_dir():
    return activity().getFilesDir().getAbsolutePath()


def keep_screen_on(on=True):
    from android.runnable import run_on_ui_thread
    WindowManager = autoclass("android.view.WindowManager$LayoutParams")

    @run_on_ui_thread
    def _apply():
        w = activity().getWindow()
        if on:
            w.addFlags(WindowManager.FLAG_KEEP_SCREEN_ON)
        else:
            w.clearFlags(WindowManager.FLAG_KEEP_SCREEN_ON)
    _apply()


# ---------------------------------------------------------------- audio

class AudioPlayer:
    """One MediaPlayer per stem, started together. The first stem is the
    master clock. MediaPlayer also plays .mid files with the built-in
    synth, which is how MIDI-only songs get a backing track."""

    supports_speed = SDK >= 23

    def __init__(self, paths):
        self.players = []
        self.paths = list(paths)
        for p in self.paths:
            mp = MediaPlayer()
            mp.setDataSource(p)
            mp.prepare()
            self.players.append(mp)
        self.speed = 1.0
        self.playing = False
        self._last_resync = 0.0

    @property
    def duration(self):
        return max(mp.getDuration() for mp in self.players) / 1000.0

    def position(self):
        return self.players[0].getCurrentPosition() / 1000.0

    def play(self):
        for mp in self.players:
            mp.start()
        if self.speed != 1.0:
            self._apply_speed()
        self.playing = True

    def pause(self):
        for mp in self.players:
            if mp.isPlaying():
                mp.pause()
        self.playing = False

    def seek(self, t):
        ms = max(0, int(t * 1000))
        for mp in self.players:
            if SDK >= 26:
                mp.seekTo(ms, MediaPlayer.SEEK_CLOSEST)
            else:
                mp.seekTo(ms)

    def set_speed(self, speed):
        if not self.supports_speed:
            return False
        self.speed = speed
        # Careful: setPlaybackParams on a paused player starts it. Only
        # apply while playing; play() re-applies.
        if self.playing:
            self._apply_speed()
        return True

    def _apply_speed(self):
        for mp in self.players:
            params = mp.getPlaybackParams().setSpeed(float(self.speed)).setPitch(1.0)
            mp.setPlaybackParams(params)

    def set_volume(self, path, vol):
        for p, mp in zip(self.paths, self.players):
            if p == path:
                mp.setVolume(float(vol), float(vol))

    def tick(self):
        """Keep stems aligned with the master every couple of seconds."""
        now = time.monotonic()
        if not self.playing or len(self.players) < 2 or now - self._last_resync < 2.0:
            return
        self._last_resync = now
        master = self.players[0].getCurrentPosition()
        for mp in self.players[1:]:
            if abs(mp.getCurrentPosition() - master) > 60:
                mp.seekTo(master)

    def release(self):
        for mp in self.players:
            try:
                mp.stop()
            except Exception:
                pass
            mp.release()
        self.players = []


# ---------------------------------------------------------------- MIDI

class MidiInput:
    def __init__(self):
        Bridge = autoclass("org.drumlight.MidiBridge")
        self.bridge = Bridge(activity())
        self.bridge.start()

    @property
    def status(self):
        return self.bridge.getStatus()

    def devices(self):
        return list(self.bridge.getDeviceNames())

    def poll(self):
        """[(kind, number, value, monotonic_seconds), ...]"""
        flat = self.bridge.poll()
        out = []
        for i in range(0, len(flat), 4):
            kind = "note" if flat[i] == 1 else "cc"
            out.append((kind, int(flat[i + 1]), int(flat[i + 2]), flat[i + 3] / 1e9))
        return out

    def close(self):
        self.bridge.close()
