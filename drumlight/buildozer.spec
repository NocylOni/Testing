[app]
title = DrumLight
package.name = drumlight
package.domain = org.drumlight
source.dir = .
source.include_exts = py,png,jpg,kv,atlas,mid,json,ttf
source.exclude_dirs = tests,tools,bin,.buildozer,java,.vscode
version = 0.1.0

# mido is pure Python (needs "packaging"); pyjnius talks to Android's Java APIs.
requirements = python3,kivy,mido,packaging,pyjnius,android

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
# Pin a released build-tools version: left unset, buildozer grabs the newest
# listing, which can be a release candidate sdkmanager then can't install.
android.build_tools_version = 34.0.0
android.archs = arm64-v8a, armeabi-v7a
android.accept_sdk_license = True
android.allow_backup = True

[buildozer]
log_level = 2
warn_on_root = 1
