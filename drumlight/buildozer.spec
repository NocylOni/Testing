[app]
title = DrumLight
package.name = drumlight
package.domain = org.drumlight
source.dir = .
source.include_exts = py,png,jpg,kv,atlas,mid,json,ttf
source.exclude_dirs = tests,tools,bin,.buildozer,java,.vscode
version = 0.1.0

# mido is pure Python (needs "packaging"); pyjnius talks to Android's Java APIs.
# charset_normalizer is pinned below 3.5: from 3.5 it ships Android wheels,
# which python-for-android's resolver picks but its installer then rejects
# ("not a supported wheel on this platform"). It only arrives as a
# dependency of requests, which Kivy's recipe pulls in; we don't use it.
requirements = python3,kivy,mido,packaging,pyjnius,android,charset_normalizer==3.4.9

orientation = landscape
fullscreen = 1

# The Java MIDI receiver (pyjnius can't subclass android.media.midi.MidiReceiver).
android.add_src = java

# MANAGE_EXTERNAL_STORAGE = "All files access": needed on Android 11+ to read
# .mid/.ini/.json charts in shared folders. Fine for a sideloaded app;
# Google Play would ask you to justify it.
android.permissions = MANAGE_EXTERNAL_STORAGE, READ_EXTERNAL_STORAGE, READ_MEDIA_AUDIO, WAKE_LOCK

android.api = 34
android.minapi = 24
android.archs = arm64-v8a, armeabi-v7a
android.accept_sdk_license = True
android.allow_backup = True

[buildozer]
log_level = 2
warn_on_root = 1
