# DrumLight for Windows

Play along to your own songs on the Yamaha DD-75, rhythm-game style. Notes
fall down a highway, and a drawing of the DD-75 lights up the pad to hit.
The charts come from the songs' **drum sheets**: a PDF, or better, a
MusicXML or MIDI file.

## Start

1. Unzip `DrumLight-windows.zip` anywhere (e.g. `Documents\DrumLight`).
2. Double-click **DrumLight.exe**. A small black window opens (that's the
   program; close it to quit), and the app opens in your browser.
   Use **Chrome or Edge**: only those can read the drum kit over USB.
3. The demo song is already there: click **Play**.

Windows SmartScreen may warn about an "unrecognised app" because the exe
isn't code-signed: *More info → Run anyway*.

## The songs folder

Next to `DrumLight.exe` there's a `songs` folder. A song is an audio file
and a sheet **with the same name**:

```
songs\
  Toto - Rosanna.mp3
  Toto - Rosanna.pdf          drum sheet (read by Audiveris, see below)
  Queen - Another One.mp3
  Queen - Another One.musicxml   digital sheet: read exactly, no Audiveris needed
```

Audio: mp3, ogg, wav, m4a, flac. Sheets: pdf, png, jpg, tif (scanned or
printed), or musicxml, mxl, xml, mid (digital). If both a PDF and a digital
sheet exist, the digital one wins.

You can drop files in the folder (**Open songs folder** button), or use
**+ Add song** in the app, which uploads and converts in one go. Dragging
files onto the song list works too.

## PDF sheets need Audiveris

Reading notes from a picture of a page is *optical music recognition*
(OMR). DrumLight uses **Audiveris**, a free, open-source OMR program that
supports drum notation since version 5.3:

1. Download the Windows installer (`.msi`) from
   <https://github.com/Audiveris/audiveris/releases> and install it.
2. In DrumLight, press **Convert** on the song. DrumLight finds Audiveris in
   `C:\Program Files\Audiveris` by itself. If it doesn't, set the path in
   **Settings**.

Converting a PDF takes from several seconds to a few minutes per page.

**How well it works, honestly:** OMR is good on clean, computer-typeset
sheets (MuseScore, Guitar Pro, Sibelius exports, most published books) and
gets worse with scans, phone photos, handwriting, and busy notation
(stickings, lots of text, unusual drum keys). Wrong notes in the chart come
from misreading; press **Sheet** to compare against the original. If a
sheet came from software, ask for or export **MusicXML** instead: it's read
perfectly. Musescore.com, Songsterr and Guitar Pro can export it.

## Fix drums: when the sheet reader mislabels an instrument

OMR mistakes are usually systematic: a whole instrument lands on the wrong
drum, because publishers place cymbals differently on the staff. **Fix
drums** on a song lists what the reader found ("Closed Hi Hat · x-head at
G5, 56 notes") and which drum each one plays. Change the wrong one and the
song converts again. One correction fixes every note of that kind.

Measured on a typeset test sheet (`tests/fixtures/demo-drums.pdf`, 209
notes) with Audiveris 5.11: 207 notes found, 72% on the right drum
straight away. The ride was read as a hi-hat. After one Fix drums change
(Closed Hi Hat → Ride), 98% were right. Real-world sheets will vary.

## Sync: lining the sheet up with the recording

A sheet says *which beat*, not *which second of your MP3*. Recordings have
intros, count-ins, and tempos that differ from the sheet. Open **Sync**:

* **Auto-sync** listens to the audio and finds where the sheet's notes best
  match the drums it hears, including the tempo.
* **Play** with *click on drum notes* on: the clicks should sit on the drums.
  If not, nudge the start (±10/100 ms) or tempo, or press **Tap** on the
  song's first drum hit.
* **Save sync**. The song card shows *Sync ✓*.

What sync can't fix: songs that speed up or slow down a lot (live
recordings, rubato), and repeats that the recording plays a different
number of times than the sheet.

## Connecting the DD-75

Plug the DD-75 into the PC with USB (or a USB-MIDI cable) **before**
opening the page. Chrome or Edge will ask to allow MIDI devices: allow it.
The top bar then shows *Kit: …*.

Then go to **Settings → Learn my pads** and hit each pad when asked. The
pedals count too. Settings also has latency (if hits feel early or late;
the results screen suggests a value), sensitivity, which pad plays which
drum, and highway speed.

No kit? Keyboard: **Q W E R T Y** = upper pads, **F/J** = big pads,
**V** = hi-hat pedal, **Space** = kick, **P** = pause, **← →** = 5 s.

## Playing

Notes come toward you down a track and you hit them as they reach the line.
The shapes follow drum notation: **x** = hi-hat, **circled x** = crash,
**diamond** = ride, **round heads** = snare and toms, a **line across the
track** = kick, a **dashed line** on the left = hi-hat pedal. Bigger and
glowing means accented; smaller means a ghost note. **Hide kit** (or **K**)
hides the DD-75 drawing so you only see the track. Clicking on the track
plays the lane you click.

Pick a difficulty (Easy: kick, snare and cymbals on the beat; Medium: the
groove simplified; Hard: nearly everything; Expert: the full sheet) and a
speed (50–100 %, pitch preserved). During play: pause, ±5 s, restart, seek
bar. Scores and stars are kept per song and difficulty (only full runs at
100 % speed count).

## For developers

```
cd drumlight-pc
python server.py              # http://127.0.0.1:8765, opens the browser
python -m pytest tests        # Python tests
node --test tests/core.test.js
python tools/make_demo.py     # regenerate the demo song
python tools/omr_check.py tests/fixtures/demo-drums.pdf "songs/DrumLight - Demo Groove.musicxml"
```

Standard library only; no pip installs needed to run. The GitHub workflow
`.github/workflows/drumlight-windows.yml` runs the tests and a real
Audiveris check on a typeset PDF, then builds `DrumLight.exe` with
PyInstaller.

The server listens only on 127.0.0.1 and refuses requests from other
websites, so nothing outside your PC can reach it.
