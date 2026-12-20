"""Run Audiveris (free, open-source OMR) to turn a PDF/image into MusicXML.

Audiveris 5.3+ reads drum notation when its "drumNotation" processing switch
is on; in batch mode that is set with
    -constant org.audiveris.omr.sheet.ProcessingSwitches.drumNotation=true
(Audiveris docs, "Drums" and "Command line interface" pages).
"""
from __future__ import annotations

import glob
import os
import shutil
import subprocess

DRUM_SWITCH = "org.audiveris.omr.sheet.ProcessingSwitches.drumNotation=true"
TIMEOUT = 20 * 60          # big multi-page scores can take minutes

CANDIDATES = [
    r"C:\Program Files\Audiveris\Audiveris.exe",
    r"C:\Program Files\Audiveris\bin\Audiveris.exe",
    r"C:\Program Files\Audiveris\bin\Audiveris.bat",
    r"C:\Program Files (x86)\Audiveris\Audiveris.exe",
    r"C:\Program Files (x86)\Audiveris\bin\Audiveris.bat",
    os.path.expandvars(r"%LOCALAPPDATA%\Programs\Audiveris\Audiveris.exe"),
    "/opt/audiveris/bin/Audiveris",
    "/Applications/Audiveris.app/Contents/MacOS/Audiveris",
]


def find(configured=None):
    """Path to the Audiveris launcher, or None."""
    for p in [configured, os.environ.get("AUDIVERIS")]:
        if p and os.path.isfile(p):
            return p
    for name in ("Audiveris", "audiveris"):
        w = shutil.which(name)
        if w:
            return w
    for p in CANDIDATES:
        if p and os.path.isfile(p):
            return p
    return None


class OmrError(Exception):
    pass


def command(exe, sheet, outdir):
    return [exe, "-batch", "-transcribe", "-export",
            "-constant", DRUM_SWITCH,
            "-output", outdir, "--", sheet]


def run(exe, sheet, outdir, log_path=None, runner=subprocess.run):
    """Run Audiveris on ``sheet``; return the exported MusicXML files in
    reading order (one per movement)."""
    if not exe:
        raise OmrError("Audiveris isn't installed (needed to read PDF sheets). "
                       "Install it, or put a MusicXML/MIDI file next to the song instead.")
    os.makedirs(outdir, exist_ok=True)
    before = set(_exports(outdir))
    cmd = command(exe, sheet, outdir)
    kwargs = dict(stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=TIMEOUT)
    if os.name == "nt":
        kwargs["creationflags"] = 0x08000000      # CREATE_NO_WINDOW
    try:
        res = runner(cmd, **kwargs)
    except subprocess.TimeoutExpired:
        raise OmrError("Audiveris took longer than %d minutes and was stopped" % (TIMEOUT // 60))
    except OSError as e:
        raise OmrError("Couldn't start Audiveris: %s" % e)
    out = res.stdout.decode("utf-8", "replace") if res.stdout else ""
    if log_path:
        with open(log_path, "w", encoding="utf-8") as f:
            f.write(" ".join('"%s"' % c if " " in c else c for c in cmd) + "\n\n" + out)
    files = [f for f in _exports(outdir) if f not in before] or _exports(outdir)
    if not files:
        tail = "\n".join(out.strip().splitlines()[-6:])
        raise OmrError("Audiveris produced no MusicXML (exit code %s). %s"
                       % (res.returncode, tail or "See the log file."))
    return files


def _exports(outdir):
    files = [f for f in glob.glob(os.path.join(outdir, "**", "*.mxl"), recursive=True)]
    files += [f for f in glob.glob(os.path.join(outdir, "**", "*.musicxml"), recursive=True)]
    return sorted(files, key=_movement_key)


def _movement_key(path):
    """book.mxl, book.mvt1.mxl, book.mvt2.mxl ... in order."""
    base = os.path.basename(path)
    num = 0
    if ".mvt" in base:
        tail = base.split(".mvt", 1)[1].split(".")[0]
        num = int(tail) if tail.isdigit() else 0
    return (os.path.dirname(path), num, base)
