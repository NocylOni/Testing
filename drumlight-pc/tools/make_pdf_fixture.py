"""Typeset the demo groove as a PDF drum sheet with LilyPond.

Used to test the PDF -> Audiveris -> chart path against a known answer:
the PDF holds exactly the notes of the demo MusicXML.

    python tools/make_pdf_fixture.py out_dir      (needs `lilypond` on PATH)
"""
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import make_demo  # noqa: E402

LY = {"kick": "bd", "snare": "sn", "hihat": "hh", "crash": "cymc", "ride": "cymr",
      "tom1": "tomh", "tom2": "tommh", "tom3": "toml", "hhpedal": "hhp"}
DUR = {1: "16", 2: "8", 4: "4", 8: "2", 16: "1"}


def lilypond_source(bars):
    out = []
    for bar in bars:
        toks = []
        for _start, dur, roles in bar:
            names = " ".join(LY[r] for r in roles)
            toks.append(("<%s>" % names if len(roles) > 1 else names) + DUR[dur])
        out.append(" ".join(toks) + " |")
    return r"""\version "2.24.0"
\header { title = "Demo Groove" composer = "DrumLight" tagline = ##f }
\paper { #(set-paper-size "a4") }
\score {
  \new DrumStaff \with { instrumentName = "Drums" }
  \drummode { \tempo 4 = %d \time 4/4
%s
  \bar "|." }
  \layout { }
}
""" % (make_demo.BPM, "\n".join("    " + b for b in out))


def main(argv):
    out = argv[1] if len(argv) > 1 else "."
    os.makedirs(out, exist_ok=True)
    ly = os.path.join(out, "demo-drums.ly")
    with open(ly, "w", encoding="utf-8") as f:
        f.write(lilypond_source(make_demo.build()))
    subprocess.run(["lilypond", "-o", os.path.join(out, "demo-drums"), ly], check=True)
    print("Wrote", os.path.join(out, "demo-drums.pdf"))


if __name__ == "__main__":
    main(sys.argv)
