"""Grade the PDF -> Audiveris -> chart path against a known answer.

    python tools/omr_check.py SHEET.pdf TRUTH.musicxml [--min-recall 0.6]

Runs the real conversion (the same code the app uses) on SHEET.pdf, then
compares the Expert chart with TRUTH note by note, in beats (so a tempo the
sheet reader missed doesn't count against it). Prints recall/precision and
the most common confusions; exits 1 if recall is below --min-recall.
"""
import argparse
import collections
import os
import shutil
import sys
import tempfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from drumpc import musicxml                          # noqa: E402
from drumpc.library import Library                   # noqa: E402


def beats(notes, bpm):
    return [(round(t * bpm / 60.0, 3), role) for t, role in notes]


def match(truth, got, tol=0.06):
    """Greedy matching by beat position; returns (hits, role_confusions, extra)."""
    used = [False] * len(got)
    hits, confusions = 0, collections.Counter()
    for b, role in truth:
        cands = [i for i, (gb, gr) in enumerate(got) if not used[i] and abs(gb - b) <= tol]
        same = [i for i in cands if got[i][1] == role]
        if same:
            used[same[0]] = True
            hits += 1
        elif cands:
            confusions[(role, got[cands[0]][1])] += 1
    return hits, confusions, used.count(False) - sum(confusions.values())


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("sheet")
    ap.add_argument("truth")
    ap.add_argument("--min-recall", type=float, default=0.6)
    ap.add_argument("--remap", help='JSON {"sheet label": "role"} to apply, as the Fix drums screen does')
    ap.add_argument("--keep", help="copy Audiveris' output (MusicXML, log) to this folder")
    a = ap.parse_args(argv)

    truth_sc = musicxml.parse(a.truth)
    truth = beats([(n.time, n.role) for n in truth_sc.notes], truth_sc.bpm)

    d = tempfile.mkdtemp()
    try:
        shutil.copy(a.sheet, os.path.join(d, "Check.pdf"))
        open(os.path.join(d, "Check.mp3"), "wb").close()
        lib = Library(d)
        if a.remap:
            import json
            lib.set_remap("Check", json.loads(a.remap))
        res = lib.convert("Check")
        log = os.path.join(lib.work, "Check.omr.log")
        if os.path.exists(log):
            with open(log, encoding="utf-8", errors="replace") as f:
                tail = f.read()[-3000:]
            print("---- Audiveris log (tail) ----\n" + tail + "\n------------------------------")
        if a.keep:
            shutil.copytree(lib.work, a.keep, dirs_exist_ok=True)
        if res.get("error"):
            print("CONVERSION FAILED:", res["error"])
            return 1
        got = beats([(t, r) for t, r, _v in res["difficulties"]["expert"]], res["bpm"])
    finally:
        shutil.rmtree(d, ignore_errors=True)

    hits, conf, extra = match(truth, got)
    recall = hits / len(truth)
    precision = hits / max(1, len(got))
    print("truth notes: %d   read notes: %d" % (len(truth), len(got)))
    print("tempo found on sheet: %s (bpm used %.1f)" % (res.get("tempo_found"), res["bpm"]))
    print("recall %.1f%%   precision %.1f%%   extra notes %d" % (100 * recall, 100 * precision, extra))
    for (want, saw), n in conf.most_common(8):
        print("  %-8s read as %-8s x%d" % (want, saw, n))
    print("what the sheet reader reported (label -> role, count):")
    for label, info in sorted(res.get("sources", {}).items(), key=lambda kv: -kv[1]["count"]):
        print("  %-45s %-8s x%d" % (label, info["role"] or "(ignored)", info["count"]))
    for w in res.get("warnings", [])[:10]:
        print("  warning:", w)
    return 0 if recall >= a.min_recall else 1


if __name__ == "__main__":
    sys.exit(main())
