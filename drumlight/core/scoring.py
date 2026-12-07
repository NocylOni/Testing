"""Hit judging, combo and score. No Kivy, no Android: pure and testable."""
from __future__ import annotations

from bisect import bisect_left

PERFECT, GOOD, OK, MISS = "perfect", "good", "ok", "miss"

# Half-widths of the timing windows, in seconds.
WINDOWS = {
    "normal": {PERFECT: 0.045, GOOD: 0.090, OK: 0.135},
    "lenient": {PERFECT: 0.060, GOOD: 0.120, OK: 0.180},
}
POINTS = {PERFECT: 100, GOOD: 70, OK: 40, MISS: 0}


def multiplier_for(combo):
    return min(4, 1 + combo // 10)


class Judge:
    """Tracks which notes were hit.

    ``notes`` is a sorted list of (time, pad) tuples. Pads are whatever
    identifiers the caller uses ("p1", "kick"...); a hit on a pad can only
    match notes on that same pad.
    """

    def __init__(self, notes, windows="normal", strict=False):
        self.notes = list(notes)
        self.win = WINDOWS[windows]
        self.max_win = self.win[OK]
        self.strict = strict          # overhits break the combo
        self.result = [None] * len(self.notes)
        self.hit_error = [None] * len(self.notes)   # seconds, + = late
        self._by_pad = {}
        for i, (t, pad) in enumerate(self.notes):
            self._by_pad.setdefault(pad, ([], []))
            self._by_pad[pad][0].append(t)
            self._by_pad[pad][1].append(i)
        self._miss_cursor = 0
        self.practice = False          # set once the player rewinds/seeks
        self.reset_stats()

    def reset_stats(self):
        self.score = 0
        self.combo = 0
        self.max_combo = 0
        self.overhits = 0
        self.counts = {PERFECT: 0, GOOD: 0, OK: 0, MISS: 0}

    # ------------------------------------------------------------ input
    def hit(self, pad, t):
        """Register a hit on ``pad`` at song time ``t``.

        Returns (judgement, note_index) or ("overhit", None).
        """
        lists = self._by_pad.get(pad)
        best = None
        if lists:
            times, idxs = lists
            k = bisect_left(times, t - self.max_win)
            while k < len(times) and times[k] <= t + self.max_win:
                i = idxs[k]
                if self.result[i] is None:
                    err = t - times[k]
                    if best is None or abs(err) < abs(best[1]):
                        best = (i, err)
                    elif abs(err) > abs(best[1]):
                        break   # moving away from the hit; done
                k += 1
        if best is None:
            self.overhits += 1
            if self.strict:
                self.combo = 0
            return "overhit", None
        i, err = best
        a = abs(err)
        grade = PERFECT if a <= self.win[PERFECT] else GOOD if a <= self.win[GOOD] else OK
        self._apply(i, grade)
        self.hit_error[i] = err
        return grade, i

    def update(self, t):
        """Mark notes as missed once their window has passed. Returns the
        indices that were just missed."""
        missed = []
        n = len(self.notes)
        while self._miss_cursor < n and self.notes[self._miss_cursor][0] < t - self.max_win:
            i = self._miss_cursor
            if self.result[i] is None:
                self._apply(i, MISS)
                missed.append(i)
            self._miss_cursor += 1
        return missed

    def _apply(self, i, grade):
        self.result[i] = grade
        self.counts[grade] += 1
        if grade == MISS:
            self.combo = 0
            return
        self.combo += 1
        self.max_combo = max(self.max_combo, self.combo)
        self.score += POINTS[grade] * multiplier_for(self.combo)

    # ------------------------------------------------------------ seeking
    def seek(self, t):
        """Forget results for notes at or after ``t`` so they can be played
        again. Earlier notes count as missed only if they were never
        reached. A seek turns the run into practice (no high score)."""
        self.practice = True
        for i, (nt, _) in enumerate(self.notes):
            if nt >= t - self.max_win:
                if self.result[i] is not None:
                    self.counts[self.result[i]] -= 1
                self.result[i] = None
                self.hit_error[i] = None
        self._miss_cursor = bisect_left([nt for nt, _ in self.notes], t - self.max_win)
        self.combo = 0

    # ------------------------------------------------------------ summary
    @property
    def judged(self):
        return sum(self.counts.values())

    @property
    def accuracy(self):
        """0..1, weighted like the points."""
        j = self.judged
        if not j:
            return 0.0
        return sum(POINTS[g] * c for g, c in self.counts.items()) / (100.0 * j)

    @property
    def multiplier(self):
        return multiplier_for(self.combo)

    def stars(self):
        a = self.accuracy
        return 5 if a >= .95 else 4 if a >= .85 else 3 if a >= .70 else 2 if a >= .5 else 1

    def mean_error_ms(self):
        """Average early/late of the hits: a hint for latency calibration."""
        errs = [e for e in self.hit_error if e is not None]
        return 1000.0 * sum(errs) / len(errs) if errs else 0.0
