# DrumLight: a rhythm game for the Yamaha DD-75

Play along with songs on your DD-75 (8 pads + kick and hi-hat pedals). The
app draws the kit as seen from above. A ring closes in on the pad you have
to hit and the pad lights up on the beat. Your real hits arrive over MIDI and
are scored Perfect / Good / OK / Miss, with combo, multiplier, stars and
high scores.

![game](docs/game.png)

Written in Python with [Kivy](https://kivy.org), packaged for Android with
[Buildozer](https://buildozer.readthedocs.io). Develop and test on your PC in
VS Code, install the APK on your phone.

## What's in it

| Feature | Notes |
|---|---|
| 4 difficulties | Rock Band / Clone Hero charts have hand-made ones. For anything else they are generated (Easy ≈ quarter notes, Medium ≈ eighths, Hard ≈ sixteenths, with fewer limbs and fewer drum types). |
| Transport | Play/pause, -5 s / +5 s, a seek bar, restart, a 2-second count-in |
| Practice speed | 50–100 % without pitch change (Android 6+) |
| Drum stem mute | Clone Hero songs often include `drums.ogg`. Mute it and you replace the drummer. |
| Learn pads | Hit each blinking pad once. The app records whatever MIDI note your kit sends, so kit changes or custom note numbers don't matter. |
| Pad ↔ drum mapping | Choose which pad is snare, ride, hi-hat, ... |
| Latency calibration | Manual slider, plus a one-tap fix on the results screen ("you hit 30 ms late on average") |
| Touch play | Tap the pads on screen to try it without the kit |

## 1. Connect the DD-75 to the phone

The DD-75 sends standard MIDI. Yamaha's DD-75 MIDI Reference says that
"regardless of the Local Control setting, the instrument's performance data
is always sent to the MIDI OUT terminals", so the kit keeps making sound
while it reports your hits.

You need:

* **A USB-OTG adapter** for the phone (USB-C to USB-A, about $5), plus
* **A cable from the DD-75 into it.** If your DD-75 has a USB port, use a
  plain USB cable. If you use its 5-pin MIDI OUT, get a **USB-MIDI interface
  cable** (the manual mentions a "commercially available USB-MIDI
  interface"). Class-compliant ones work on Android without drivers.

> I couldn't open Yamaha's PDF from my sandbox, so check the rear panel. If
> you see a USB port labelled for a computer, it carries MIDI. Either way the
> app sees it the same.

The hi-hat pedal may send a note or a CC (controller) message. The
**Learn pads** screen accepts both.

**Tip:** the DD-75's own speakers have a small delay, and so does the phone.
If the timing feels off, play a song and use the "adjust latency" button on
the results screen.

## 2. Songs: where they come from

Put songs in `/sdcard/DrumLight/`, `Music/` or `Download/` on the phone, or
add any folder in Settings. Four kinds work:

1. **Clone Hero / Rock Band song folders** (best): `notes.mid` + `song.ini`
   + audio (`song.ogg`, `drums.ogg`, ...). These have human-made drum charts
   in four difficulties, with real cymbal/tom distinction. This format is
   widely used by the community.
2. **Your MP3 + a drum MIDI**: `Artist - Title.mp3` next to
   `Artist - Title.mid`. Any General MIDI file with drums on channel 10
   works. MIDI from the internet often doesn't line up with your recording,
   so use **Song offset** on the song screen to shift it.
3. **Your MP3 + an auto chart**: run the PC tool below and you get
   `Artist - Title.json` next to the MP3.
4. **A MIDI file alone**: Android plays the MIDI itself as the backing
   track with its built-in synth, so it's always in sync. The included
   `Demo Groove` works this way.

### Auto-charting your own music (on the PC)

```bash
pip install librosa
python tools/autochart.py "C:/Users/you/Music/Artist - Song.mp3"
python tools/autochart.py "C:/Users/you/Music/Some Album/"     # whole folder
python tools/autochart.py --stems song.mp3    # better: separates drums first (pip install demucs)
```

It detects drum attacks and sorts them into kick / snare / hi-hat by
frequency, snapped to the beat. On a clean synthetic loop it recovers 48 of
48 notes. On a dense real mix, expect a usable rough draft, not a
transcription. `--stems` helps a lot.

### About Prism

Prism (the Android music player, an unofficial YouTube Music client) has
no API or intent that lets another app read its audio or follow its
playback, and Android doesn't allow capturing another app's audio for this.
So there's no direct link. What works: the local files Prism plays are
ordinary files on the phone. Point DrumLight at the same folder and chart
those songs. Streamed YouTube Music tracks can't be used.

## 3. Develop in VS Code (Windows/Mac/Linux)

```bash
cd drumlight
python -m venv .venv
.venv\Scripts\activate            # Windows  (macOS/Linux: source .venv/bin/activate)
pip install -r requirements-dev.txt
python tools/make_demo.py         # regenerates the demo song
python main.py                    # or F5 in VS Code ("DrumLight (desktop)")
python -m pytest -q tests         # 17 tests
```

On the PC, plug the DD-75 in with the same cable and it works through
`python-rtmidi`. Without a kit, use the keyboard:

| Key | Pad | Key | Pad |
|---|---|---|---|
| Q W E R T Y | the six upper pads, left to right | F / J | big left / big right |
| V | hi-hat pedal | Space | kick |
| P | pause | ← / → | -5 s / +5 s |

Desktop audio uses Kivy's player (`pip install ffpyplayer` for proper
seeking). The desktop can't play `.mid` backing tracks, so those run silent
with only the chart.

## 4. Build the Android APK

Buildozer only runs on Linux or macOS. On Windows, pick one:

* **GitHub Actions (no setup):** push this repo, open *Actions →
  DrumLight APK → Run workflow*, and download the `drumlight-apk` artifact
  when it finishes (the first build takes about 20 min, later builds are
  cached). The workflow is in `.github/workflows/drumlight-android.yml`.
* **WSL2 (Ubuntu):** `pip install buildozer cython`, install the system
  packages listed in the workflow, then `cd drumlight && buildozer android debug`.
  The APK appears in `drumlight/bin/`.

Install the APK on the phone (allow "install unknown apps"). On first launch,
open Settings → **Allow reading song files**. Android 11+ requires "All
files access" before an app can read `.mid`/`.ini`/`.json` files outside its
own folder.

## How it's built

```
main.py                 app, screen routing, MIDI/keyboard dispatch
core/chart.py           MIDI (GM + Rock Band PART DRUMS + tom markers) and JSON loading
core/difficulty.py      generates easy/medium/hard from a full part, tempo-aware
core/scoring.py         timing windows, combo, multiplier, seek/rewind handling
core/clock.py           smooth song clock over MediaPlayer's coarse position
core/library.py         finds songs in folders
core/config.py          pad layout, MIDI learn, pad mapping, settings, high scores
backends/android_backend.py   MediaPlayer (multi-stem, speed), permissions
backends/desktop_backend.py   Kivy audio, mido/rtmidi, keyboard
java/org/drumlight/MidiBridge.java   Android MIDI receiver (see below)
ui/drumkit.py           the DD-75 drawing and the approach rings
ui/screens.py           library, song, game, results, settings, learn, mapping
tools/                  autochart.py, make_demo.py
```

**Why there's one Java file in a Python app:** Android delivers MIDI
through `MidiReceiver`, which is an abstract *class*. pyjnius can implement
Java *interfaces* from Python but can't subclass classes. So a 150-line Java
receiver queues each hit with its `System.nanoTime()` timestamp, and Python
reads the queue every frame. Because Python's `time.monotonic()` uses the
same clock, hits are timed to when you struck the pad, not to when Python
got around to reading them.

## Known limits / not yet verified

* **Not yet tested on a real phone or a real DD-75.** The core logic has
  unit tests and the UI was driven headlessly on Linux. The Java MIDI parser
  was compiled and tested against stub Android classes. The Android-only
  code (MediaPlayer, permissions, MIDI device open) hasn't run on a device,
  and the GitHub Actions build hasn't been run yet either.
* The default note-to-pad guesses assume General MIDI numbers. Run
  **Learn pads** once and they no longer matter.
* Bluetooth MIDI adapters would work through the same Android API but need
  pairing code that isn't written yet. Use USB.
* `.chart` (the older Clone Hero text format) isn't supported, only `notes.mid`.
* The `delay` value in `song.ini` is treated as "notes later by N ms". If a
  Clone Hero song feels shifted, use that song's offset field.
