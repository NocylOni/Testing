"""Platform backends: audio playback, MIDI input, storage paths.

``get_backend()`` returns the Android one on a phone and the desktop one
everywhere else, so the rest of the app never checks the platform.
"""
from kivy.utils import platform


def get_backend():
    if platform == "android":
        from backends import android_backend as b
    else:
        from backends import desktop_backend as b
    return b
