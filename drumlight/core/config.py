"""Settings, pad layout, MIDI mapping and high scores (one JSON file)."""
from __future__ import annotations

import json
import os

from core.chart import (GM_DRUMS, KICK, SNARE, HIHAT, HHPEDAL, CRASH, CRASH2,
                        RIDE, TOM1, TOM2, TOM3)

# Physical layout of the DD-75 as seen by the player (see the photo in the
# README). x: 0 left -> 1 right, y: 0 bottom -> 1 top, r: radius as a
# fraction of the drawing width. Pedals sit on the floor below the unit.
PADS = {
    "p1": dict(x=0.15, y=0.88, r=0.075, name="Top left"),
    "p2": dict(x=0.25, y=0.68, r=0.080, name="Left"),
    "p3": dict(x=0.43, y=0.72, r=0.090, name="Centre left"),
    "p4": dict(x=0.62, y=0.72, r=0.090, name="Centre right"),
    "p5": dict(x=0.79, y=0.68, r=0.075, name="Right"),
    "p6": dict(x=0.86, y=0.88, r=0.068, name="Top right"),
    "p7": dict(x=0.24, y=0.34, r=0.135, name="Big left"),
    "p8": dict(x=0.79, y=0.38, r=0.115, name="Big right"),
    "hhpedal": dict(x=0.36, y=-0.16, r=0.06, name="Hi-hat pedal", pedal=True),
    "kick": dict(x=0.64, y=-0.16, r=0.06, name="Kick pedal", pedal=True),
}
PAD_ORDER = ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "hhpedal", "kick"]

DEFAULT_ROLE_TO_PAD = {
    CRASH: "p1", HIHAT: "p2", TOM1: "p3", TOM2: "p4", TOM3: "p5",
    CRASH2: "p6", SNARE: "p7", RIDE: "p8", HHPEDAL: "hhpedal", KICK: "kick",
}

ROLE_COLORS = {
    KICK: (1.0, 0.55, 0.10), SNARE: (0.95, 0.20, 0.25), HIHAT: (1.0, 0.85, 0.20),
    HHPEDAL: (0.85, 0.70, 0.30), CRASH: (0.25, 0.85, 0.40), CRASH2: (0.30, 0.95, 0.75),
    RIDE: (0.25, 0.60, 1.00), TOM1: (0.75, 0.40, 1.00), TOM2: (0.55, 0.35, 0.95),
    TOM3: (0.40, 0.30, 0.85),
}
ROLE_LABELS = {
    KICK: "KICK", SNARE: "SNARE", HIHAT: "HH", HHPEDAL: "HH PED", CRASH: "CRASH",
    CRASH2: "CRASH 2", RIDE: "RIDE", TOM1: "TOM 1", TOM2: "TOM 2", TOM3: "FLOOR",
}

DEFAULTS = {
    "song_dirs": [],
    "latency_ms": 0,            # + if you see/hear notes late relative to your hits
    "velocity_threshold": 8,    # ignore weaker hits (pad crosstalk)
    "lookahead": 1.4,           # seconds a note is visible before it's due
    "windows": "normal",        # or "lenient"
    "strict": False,            # overhits break combo
    "metronome_hit_sounds": False,
    "midi_map": {},             # "note:38" / "cc:4" -> pad id (learned)
    "role_to_pad": dict(DEFAULT_ROLE_TO_PAD),
    "song_offsets": {},         # song key -> extra offset in ms
    "highscores": {},           # "songkey|diff" -> {"score":..,"acc":..,"stars":..}
}


class Settings:
    def __init__(self, path):
        self.path = path
        self.data = json.loads(json.dumps(DEFAULTS))
        if os.path.exists(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    self.data.update(json.load(f))
            except (OSError, ValueError):
                pass   # a corrupt file shouldn't brick the app
        for role, pad in DEFAULT_ROLE_TO_PAD.items():
            self.data["role_to_pad"].setdefault(role, pad)

    def __getitem__(self, k):
        return self.data[k]

    def __setitem__(self, k, v):
        self.data[k] = v
        self.save()

    def save(self):
        d = os.path.dirname(self.path)
        if d:
            os.makedirs(d, exist_ok=True)
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.data, f, indent=1)
        os.replace(tmp, self.path)

    # ------------------------------------------------------------ mapping
    def pad_for_role(self, role):
        return self.data["role_to_pad"].get(role, DEFAULT_ROLE_TO_PAD[role])

    def pad_for_midi(self, kind, number):
        """kind is "note" or "cc". Learned mappings win; otherwise notes
        fall back to the General MIDI drum map, which is what the DD-75
        sends when "MIDI Note Number Auto Selection" is on."""
        pad = self.data["midi_map"].get("%s:%d" % (kind, number))
        if pad:
            return pad
        if kind == "note":
            role = GM_DRUMS.get(number)
            if role:
                return self.pad_for_role(role)
        return None

    def learn(self, kind, number, pad):
        m = self.data["midi_map"]
        m["%s:%d" % (kind, number)] = pad
        self.save()

    def forget_pad(self, pad):
        m = self.data["midi_map"]
        for k in [k for k, v in m.items() if v == pad]:
            del m[k]
        self.save()

    # ------------------------------------------------------------ scores
    def record_score(self, key, diff, score, acc, stars):
        hs = self.data["highscores"]
        k = "%s|%s" % (key, diff)
        old = hs.get(k)
        if old is None or score > old["score"]:
            hs[k] = {"score": score, "acc": round(acc, 4), "stars": stars}
            self.save()
            return True
        return False

    def best(self, key, diff):
        return self.data["highscores"].get("%s|%s" % (key, diff))
