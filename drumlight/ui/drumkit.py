"""The DD-75 drawn from above. Pads light up when it's time to hit them.

How to read it while playing:
  * A coloured ring appears around a pad ``lookahead`` seconds before its
    note and shrinks onto the pad's edge exactly on the beat.
  * The pad itself fills with the drum's colour in the last instant.
  * After your hit the pad flashes: green perfect, cyan good, yellow ok,
    red for a miss. Overhits flash grey.
"""
from __future__ import annotations

import time
from bisect import bisect_left

from kivy.graphics import (Color, Ellipse, InstructionGroup, Line,
                           RoundedRectangle)
from kivy.metrics import sp
from kivy.properties import DictProperty, NumericProperty, StringProperty
from kivy.uix.label import Label
from kivy.uix.widget import Widget

from core.config import PADS, PAD_ORDER, ROLE_COLORS, ROLE_LABELS

BODY_H = 0.62            # body height as a fraction of body width
BELOW = 0.30             # room under the body for the pedals (x body height)

JUDGE_COLORS = {
    "perfect": (0.3, 1.0, 0.45), "good": (0.3, 0.85, 1.0), "ok": (1.0, 0.9, 0.3),
    "miss": (1.0, 0.25, 0.25), "overhit": (0.6, 0.6, 0.6), "learn": (1, 1, 1),
}


class DrumKit(Widget):
    lookahead = NumericProperty(1.4)
    highlight = StringProperty("")        # pad id pulsing in learn mode
    pad_roles = DictProperty({})          # pad -> [roles] (for labels/colours)

    def __init__(self, **kw):
        super().__init__(**kw)
        self._labels = {}
        self._flash = {}                  # pad -> (rgb, until_wall_time)
        self._notes = {}                  # pad -> (times[], roles[])
        self._song_t = None
        self._static = InstructionGroup()
        self._dynamic = InstructionGroup()
        self.canvas.add(self._static)
        self.canvas.add(self._dynamic)
        for pid in PAD_ORDER:
            lbl = Label(text="", font_size=sp(12), bold=True,
                        color=(1, 1, 1, .85), halign="center")
            self._labels[pid] = lbl
            self.add_widget(lbl)
        self.bind(pos=self._layout, size=self._layout, pad_roles=self._layout)

    # ------------------------------------------------------------ geometry
    def _geom(self):
        w = min(self.width, self.height / (BODY_H * (1 + BELOW) + 0.02))
        h = w * BODY_H
        ox = self.x + (self.width - w) / 2
        oy = self.y + (self.height - h * (1 + BELOW)) / 2 + h * BELOW
        return ox, oy, w, h

    def pad_xy(self, pid):
        ox, oy, w, h = self._geom()
        p = PADS[pid]
        return ox + p["x"] * w, oy + p["y"] * h, p["r"] * w

    def _layout(self, *a):
        ox, oy, w, h = self._geom()
        g = self._static
        g.clear()
        g.add(Color(0.10, 0.10, 0.11, 1))
        g.add(RoundedRectangle(pos=(ox, oy), size=(w, h), radius=[w * 0.05]))
        g.add(Color(0.16, 0.16, 0.17, 1))
        g.add(RoundedRectangle(pos=(ox + w * .42, oy + h * .50), size=(w * .18, h * .07),
                               radius=[h * .03]))          # the speaker grille
        for pid in PAD_ORDER:
            cx, cy, r = self.pad_xy(pid)
            if PADS[pid].get("pedal"):
                g.add(Color(0.12, 0.12, 0.13, 1))
                g.add(RoundedRectangle(pos=(cx - r, cy - r * 1.6), size=(2 * r, 3.2 * r),
                                       radius=[r * .3]))
            else:
                g.add(Color(0.05, 0.05, 0.05, 1))
                g.add(Ellipse(pos=(cx - r * 1.12, cy - r * 1.12), size=(r * 2.24, r * 2.24)))
                g.add(Color(0.17, 0.17, 0.18, 1))
                g.add(Ellipse(pos=(cx - r, cy - r), size=(2 * r, 2 * r)))
            lbl = self._labels[pid]
            roles = self.pad_roles.get(pid, [])
            lbl.text = "\n".join(ROLE_LABELS[x] for x in roles[:2]) or PADS[pid]["name"]
            lbl.font_size = max(sp(9), r * 0.30)
            lbl.size = (2 * r, 2 * r)
            lbl.text_size = lbl.size
            lbl.valign = "middle"
            lbl.center = (cx, cy)
        self.redraw()

    # ------------------------------------------------------------ data in
    def set_notes(self, notes):
        """notes: iterable of (time, pad, role) with effective times."""
        per = {}
        for t, pad, role in notes:
            per.setdefault(pad, ([], []))
            per[pad][0].append(t)
            per[pad][1].append(role)
        self._notes = per

    def flash(self, pad, kind):
        self._flash[pad] = (JUDGE_COLORS.get(kind, (1, 1, 1)), time.monotonic() + 0.15)

    def update(self, song_t):
        self._song_t = song_t
        self.redraw()

    # ------------------------------------------------------------ drawing
    def _pad_color(self, pad):
        roles = self.pad_roles.get(pad)
        return ROLE_COLORS[roles[0]] if roles else (1, 1, 1)

    def redraw(self):
        g = self._dynamic
        g.clear()
        now = time.monotonic()
        t = self._song_t
        la = self.lookahead
        ring_span = self._geom()[2] * 0.07
        for pid in PAD_ORDER:
            cx, cy, r = self.pad_xy(pid)
            pedal = PADS[pid].get("pedal")
            if t is not None and pid in self._notes:
                times, roles = self._notes[pid]
                k = bisect_left(times, t - 0.08)
                drew_fill = False
                while k < len(times) and times[k] <= t + la:
                    dt = times[k] - t
                    rgb = ROLE_COLORS[roles[k]]
                    if dt <= 0.07 and not drew_fill:
                        # the "hit me now" fill
                        a = 1.0 - max(0.0, -dt) / 0.08
                        g.add(Color(*rgb, a * 0.9))
                        self._shape(g, cx, cy, r, pedal)
                        drew_fill = True
                    if dt > 0:
                        frac = dt / la
                        g.add(Color(*rgb, 1.0 - frac * 0.75))
                        # grow by a fixed distance, so big pads don't
                        # get rings that cover half the kit
                        rr = r + frac * max(r * 0.9, ring_span)
                        g.add(Line(circle=(cx, cy, rr), width=max(1.5, r * 0.07)))
                    k += 1
                # faint glow on the next pad to hit, even before its ring
                if not drew_fill:
                    nxt = bisect_left(times, t)
                    if nxt < len(times) and times[nxt] - t <= la:
                        g.add(Color(*ROLE_COLORS[roles[nxt]], 0.18))
                        self._shape(g, cx, cy, r, pedal)
            if self.highlight == pid:
                pulse = 0.35 + 0.35 * abs(((now * 2) % 2) - 1)
                g.add(Color(1, 1, 1, pulse))
                self._shape(g, cx, cy, r, pedal)
            fl = self._flash.get(pid)
            if fl and fl[1] > now:
                a = (fl[1] - now) / 0.15
                g.add(Color(*fl[0], a))
                g.add(Line(circle=(cx, cy, r * 1.05), width=max(2, r * 0.12)))
                g.add(Color(*fl[0], a * 0.5))
                self._shape(g, cx, cy, r, pedal)

    @staticmethod
    def _shape(g, cx, cy, r, pedal):
        if pedal:
            g.add(RoundedRectangle(pos=(cx - r, cy - r * 1.6), size=(2 * r, 3.2 * r),
                                   radius=[r * .3]))
        else:
            g.add(Ellipse(pos=(cx - r, cy - r), size=(2 * r, 2 * r)))

    def pad_at(self, x, y):
        """Pad under a touch: lets you play on the phone screen to test."""
        for pid in PAD_ORDER:
            cx, cy, r = self.pad_xy(pid)
            rr = r * (1.6 if PADS[pid].get("pedal") else 1.0)
            if (x - cx) ** 2 + (y - cy) ** 2 <= rr * rr:
                return pid
        return None
