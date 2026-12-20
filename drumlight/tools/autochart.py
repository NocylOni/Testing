"""Make a rough drum chart from any audio file in your music library.

    pip install librosa numpy
    python tools/autochart.py "C:/Music/Some Artist - Some Song.mp3"
    python tools/autochart.py C:/Music/Album/          (every audio file)

Writes ``<same name>.json`` next to the audio. Copy both files to the
phone's DrumLight folder.

Be realistic about what this does. It is not a transcription: it finds
drum-ish attacks (percussive onsets) and sorts them into kick, snare or
hi-hat by where their energy sits in the spectrum, snapped to the beat
grid. It works best on rock/pop with clear drums and badly on dense mixes,
orchestral music or anything rubato. For real songs, a human-made Rock
Band/Clone Hero chart (notes.mid) or a drum MIDI file is far better.

If you have Demucs (pip install demucs) the --stems flag separates the
drums first, which improves results a lot on busy mixes.
"""
import argparse
import os
import subprocess
import sys
import tempfile

AUDIO_EXT = (".mp3", ".ogg", ".opus", ".wav", ".m4a", ".flac", ".aac")


def separate_drums(path):
    out = tempfile.mkdtemp(prefix="drumlight_")
    subprocess.run([sys.executable, "-m", "demucs", "--two-stems", "drums", "-o", out, path],
                   check=True)
    stem = os.path.splitext(os.path.basename(path))[0]
    for root, _, files in os.walk(out):
        if "drums.wav" in files and stem in root:
            return os.path.join(root, "drums.wav")
    raise RuntimeError("demucs output not found")


def chart_audio(path, use_stems=False, sensitivity=1.0):
    import librosa
    import numpy as np

    src = separate_drums(path) if use_stems else path
    y, sr = librosa.load(src, sr=22050, mono=True)
    if not use_stems:
        _, y = librosa.effects.hpss(y)          # keep the percussive part
    hop = 256
    S = np.abs(librosa.stft(y, n_fft=1024, hop_length=hop))
    freqs = librosa.fft_frequencies(sr=sr, n_fft=1024)
    bands = {
        "kick": (freqs >= 30) & (freqs < 150),
        "snare": (freqs >= 150) & (freqs < 2500),
        "hihat": freqs >= 6000,
    }

    tempo, beats = librosa.beat.beat_track(y=y, sr=sr, hop_length=hop)
    beat_times = librosa.frames_to_time(beats, sr=sr, hop_length=hop)
    # 1/16-note grid between detected beats
    grid = []
    for a, b in zip(beat_times[:-1], beat_times[1:]):
        grid.extend(a + (b - a) * k / 4 for k in range(4))
    grid = np.array(grid) if grid else None

    # 1. Find every attack once, on the whole percussive signal.
    env = librosa.onset.onset_strength(S=librosa.amplitude_to_db(S), sr=sr, hop_length=hop)
    delta = 0.07 / sensitivity
    onsets = librosa.onset.onset_detect(onset_envelope=env, sr=sr, hop_length=hop,
                                        delta=delta, units="frames")
    if len(onsets) == 0:
        return [], 0.0

    # 2. For each attack, how much energy *rises* in each band. Comparing
    #    each band with its own typical attack (90th percentile) stops a
    #    loud cymbal from also counting as a kick and a snare.
    P = S ** 2
    rise = {}
    for role, mask in bands.items():
        band = P[mask].sum(axis=0)
        vals = []
        for f in onsets:
            # STFT frames are centred, so the attack already shows a couple
            # of frames before the detected onset: compare well before it.
            pre = band[max(0, f - 8):max(0, f - 2)]
            before = pre.min() if len(pre) else 0.0
            after = band[max(0, f - 2):f + 3].max()
            vals.append(max(0.0, after - before))
        vals = np.array(vals)
        ref = np.percentile(vals, 90) or 1.0
        rise[role] = vals / ref

    notes = []
    total = env[onsets]
    top = np.percentile(total, 95) or 1.0
    for i, f in enumerate(onsets):
        t = float(librosa.frames_to_time(f, sr=sr, hop_length=hop))
        if grid is not None and len(grid):
            g = grid[np.argmin(np.abs(grid - t))]
            if abs(g - t) < 0.06:
                t = float(g)
        vel = int(max(30, min(127, 127 * total[i] / top)))
        strongest = max(rise, key=lambda r: rise[r][i])
        for role in rise:
            # the dominant band always counts; others need a clear attack
            if role == strongest or rise[role][i] >= 0.35:
                notes.append((round(t, 4), role, vel))

    notes.sort()
    tempo_val = float(np.atleast_1d(tempo)[0])
    return notes, tempo_val


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("paths", nargs="+")
    ap.add_argument("--stems", action="store_true", help="separate drums with demucs first")
    ap.add_argument("--sensitivity", type=float, default=1.0,
                    help=">1 finds more notes, <1 fewer (default 1.0)")
    args = ap.parse_args()

    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    from core.chart import Chart, Note, save_json

    files = []
    for p in args.paths:
        if os.path.isdir(p):
            files += [os.path.join(p, f) for f in sorted(os.listdir(p))
                      if f.lower().endswith(AUDIO_EXT)]
        else:
            files.append(p)
    for f in files:
        stem = os.path.splitext(os.path.basename(f))[0]
        title, artist = (stem.split(" - ", 1)[1], stem.split(" - ", 1)[0]) if " - " in stem else (stem, "")
        print("charting", f, "...", flush=True)
        notes, tempo = chart_audio(f, args.stems, args.sensitivity)
        chart = Chart(title=title, artist=artist, beat=60.0 / tempo if tempo else 0.5)
        chart.notes["expert"] = [Note(t, r, v) for t, r, v in notes]
        out = os.path.splitext(f)[0] + ".json"
        save_json(chart, out, audio=os.path.basename(f))
        print("  %d notes, ~%.0f BPM -> %s" % (len(notes), tempo, out))


if __name__ == "__main__":
    main()
