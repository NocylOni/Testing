"""All screens. Built in Python (no .kv files) so it's easy to follow in
VS Code with "Go to definition"."""
from __future__ import annotations


from kivy.app import App
from kivy.clock import Clock
from kivy.metrics import dp, sp
from kivy.uix.boxlayout import BoxLayout
from kivy.uix.button import Button
from kivy.uix.checkbox import CheckBox
from kivy.uix.gridlayout import GridLayout
from kivy.uix.label import Label
from kivy.uix.popup import Popup
from kivy.uix.screenmanager import Screen
from kivy.uix.scrollview import ScrollView
from kivy.uix.slider import Slider
from kivy.uix.spinner import Spinner
from kivy.uix.textinput import TextInput
from kivy.uix.togglebutton import ToggleButton

from core.chart import DIFFICULTIES, ROLES, load_chart
from core.clock import SongClock
from core.config import PADS, PAD_ORDER, ROLE_LABELS
from core.scoring import Judge
from ui.drumkit import DrumKit

ACCENT = (0.95, 0.25, 0.25, 1)
LEAD_IN = 2.0            # seconds of count-in before the song starts


def app():
    return App.get_running_app()


def btn(text, cb=None, **kw):
    kw.setdefault("size_hint_y", None)
    kw.setdefault("height", dp(48))
    kw.setdefault("font_size", sp(16))
    b = Button(text=text, **kw)
    if cb:
        b.bind(on_release=lambda *_: cb())
    return b


def label(text, **kw):
    kw.setdefault("font_size", sp(15))
    kw.setdefault("halign", "left")
    kw.setdefault("valign", "middle")
    lbl = Label(text=text, markup=True, **kw)
    lbl.bind(size=lambda w, s: setattr(w, "text_size", s))
    return lbl


def alert(title, msg):
    Popup(title=title, content=label(msg, halign="center"),
          size_hint=(0.85, 0.45)).open()


# ====================================================================== library

class LibraryScreen(Screen):
    def __init__(self, **kw):
        super().__init__(**kw)
        root = BoxLayout(orientation="vertical", padding=dp(8), spacing=dp(6))
        top = BoxLayout(size_hint_y=None, height=dp(48), spacing=dp(6))
        top.add_widget(label("[b]DrumLight[/b]  for DD-75", font_size=sp(20)))
        top.add_widget(btn("Rescan", self.rescan, size_hint_x=None, width=dp(100)))
        top.add_widget(btn("Settings", lambda: app().go("settings"),
                           size_hint_x=None, width=dp(110)))
        root.add_widget(top)
        self.search = TextInput(hint_text="Search songs…", multiline=False,
                                size_hint_y=None, height=dp(44))
        self.search.bind(text=lambda *_: self.refresh())
        root.add_widget(self.search)
        self.status = label("", size_hint_y=None, height=dp(28), font_size=sp(13),
                            color=(.7, .7, .7, 1))
        root.add_widget(self.status)
        self.list = GridLayout(cols=1, spacing=dp(4), size_hint_y=None)
        self.list.bind(minimum_height=self.list.setter("height"))
        sv = ScrollView()
        sv.add_widget(self.list)
        root.add_widget(sv)
        self.add_widget(root)

    def on_pre_enter(self, *a):
        self.refresh()

    def rescan(self):
        app().rescan()
        self.refresh()

    def refresh(self):
        a = app()
        q = self.search.text.lower().strip()
        self.list.clear_widgets()
        shown = 0
        for i, s in enumerate(a.songs):
            if q and q not in ("%s %s" % (s.title, s.artist)).lower():
                continue
            tag = {"rockband": "4 diffs", "midi": "MIDI", "json": "auto",
                   "midi-only": "MIDI only"}[s.kind]
            stem = " · drum stem" if s.has_drum_stem else ""
            text = "[b]%s[/b]\n[size=13sp][color=aaaaaa]%s  ·  %s%s[/color][/size]" % (
                s.title, s.artist or "Unknown artist", tag, stem)
            b = Button(text=text, markup=True, size_hint_y=None, height=dp(64),
                       halign="left", valign="middle", padding=(dp(12), 0))
            b.bind(size=lambda w, sz: setattr(w, "text_size", sz))
            b.bind(on_release=lambda _b, idx=i: a.open_song(idx))
            self.list.add_widget(b)
            shown += 1
        midi = a.midi.status if a.midi else "MIDI not available"
        if not a.songs:
            self.status.text = ("No songs found. Folders: %s  ·  %s"
                                % (", ".join(a.song_dirs()[:2]), midi))
        else:
            self.status.text = "%d songs  ·  %s" % (shown, midi)


# ====================================================================== song

class SongScreen(Screen):
    def __init__(self, **kw):
        super().__init__(**kw)
        self.song = None
        self.chart = None
        self.diff = "medium"
        self.speed = 1.0
        root = BoxLayout(orientation="vertical", padding=dp(12), spacing=dp(8))
        self.title_lbl = label("", font_size=sp(22), size_hint_y=None, height=dp(70))
        root.add_widget(self.title_lbl)
        self.info = label("", font_size=sp(14), size_hint_y=None, height=dp(44),
                          color=(.75, .75, .75, 1))
        root.add_widget(self.info)
        self.diff_box = GridLayout(cols=2, spacing=dp(6), size_hint_y=None, height=dp(130))
        root.add_widget(self.diff_box)

        row = BoxLayout(size_hint_y=None, height=dp(48), spacing=dp(8))
        row.add_widget(label("Speed"))
        self.speed_sp = Spinner(text="100%", values=["50%", "60%", "70%", "80%", "90%", "100%"],
                                size_hint_x=None, width=dp(110))
        self.speed_sp.bind(text=lambda w, v: setattr(self, "speed", int(v[:-1]) / 100.0))
        row.add_widget(self.speed_sp)
        root.add_widget(row)

        row = BoxLayout(size_hint_y=None, height=dp(48), spacing=dp(8))
        self.stem_cb = CheckBox(active=True, size_hint_x=None, width=dp(48))
        row.add_widget(self.stem_cb)
        self.stem_lbl = label("Play the recorded drums (untick = you are the drummer)")
        row.add_widget(self.stem_lbl)
        root.add_widget(row)

        row = BoxLayout(size_hint_y=None, height=dp(48), spacing=dp(8))
        row.add_widget(label("Song offset (ms)"))
        self.offset_in = TextInput(text="0", multiline=False, input_filter="int",
                                   size_hint_x=None, width=dp(100))
        row.add_widget(self.offset_in)
        root.add_widget(row)

        root.add_widget(Label())
        bottom = BoxLayout(size_hint_y=None, height=dp(56), spacing=dp(8))
        bottom.add_widget(btn("Back", lambda: app().go("library"), height=dp(56)))
        bottom.add_widget(btn("PLAY", self.play, height=dp(56), background_color=ACCENT))
        root.add_widget(bottom)
        self.add_widget(root)

    def load(self, song):
        self.song = song
        self.title_lbl.text = "[b]%s[/b]\n[size=15sp]%s[/size]" % (song.title, song.artist)
        try:
            self.chart = load_chart(song.chart_path, title=song.title, artist=song.artist)
        except Exception as e:
            self.chart = None
            self.info.text = "[color=ff6666]Can't read chart: %s[/color]" % e
            self.diff_box.clear_widgets()
            return
        authored = self.chart.authored
        self.info.text = ("Difficulties: hand-made" if len(authored) > 1
                          else "Difficulties below expert are generated automatically")
        self.diff_box.clear_widgets()
        st = app().settings
        for d in DIFFICULTIES:
            n = len(self.chart.for_difficulty(d))
            best = st.best(song.key, d)
            extra = "  best %d (%d/5)" % (best["score"], best["stars"]) if best else ""
            tb = ToggleButton(text="%s  (%d)%s" % (d.capitalize(), n, extra),
                              group="diff", state="down" if d == self.diff else "normal",
                              allow_no_selection=False)
            tb.bind(on_release=lambda w, dd=d: setattr(self, "diff", dd))
            self.diff_box.add_widget(tb)
        has_stem = song.has_drum_stem
        self.stem_cb.disabled = not has_stem
        self.stem_cb.active = True
        self.stem_lbl.text = ("Play the recorded drums (untick = you are the drummer)"
                              if has_stem else "[color=888888]No separate drum track in this song[/color]")
        self.offset_in.text = str(st["song_offsets"].get(song.key, 0))

    def play(self):
        if not self.chart:
            return
        st = app().settings
        try:
            st["song_offsets"][self.song.key] = int(self.offset_in.text or 0)
            st.save()
        except ValueError:
            pass
        app().start_game(self.song, self.chart, self.diff, self.speed, self.stem_cb.active)


# ====================================================================== game

class GameScreen(Screen):
    def __init__(self, **kw):
        super().__init__(**kw)
        self.audio = None
        self.judge = None
        self._ev = None
        root = BoxLayout(orientation="vertical", padding=dp(6), spacing=dp(4))

        hud = BoxLayout(size_hint_y=None, height=dp(40), spacing=dp(8))
        self.title_lbl = label("", font_size=sp(14))
        self.score_lbl = label("", halign="right", font_size=sp(18))
        hud.add_widget(self.title_lbl)
        hud.add_widget(self.score_lbl)
        root.add_widget(hud)

        self.kit = DrumKit()
        self.kit.bind(on_touch_down=self._touch)
        root.add_widget(self.kit)

        self.judge_lbl = label("", halign="center", font_size=sp(22), size_hint_y=None,
                               height=dp(30))
        root.add_widget(self.judge_lbl)

        self.progress = Slider(min=0, max=1, value=0, size_hint_y=None, height=dp(30))
        self._dragging = False
        self.progress.bind(on_touch_down=self._progress_press,
                           on_touch_up=self._progress_release)
        root.add_widget(self.progress)

        ctl = BoxLayout(size_hint_y=None, height=dp(52), spacing=dp(4))
        ctl.add_widget(btn("Quit", self.quit, height=dp(52)))
        ctl.add_widget(btn("Restart", self.restart, height=dp(52)))
        ctl.add_widget(btn("-5s", lambda: self.seek_rel(-5), height=dp(52)))
        self.play_btn = btn("Pause", self.toggle, height=dp(52), background_color=ACCENT)
        ctl.add_widget(self.play_btn)
        ctl.add_widget(btn("+5s", lambda: self.seek_rel(5), height=dp(52)))
        self.speed_sp = Spinner(text="100%", values=["50%", "60%", "70%", "80%", "90%", "100%"],
                                size_hint_y=None, height=dp(52))
        self.speed_sp.bind(text=lambda w, v: self.set_speed(int(v[:-1]) / 100.0))
        ctl.add_widget(self.speed_sp)
        root.add_widget(ctl)
        self.add_widget(root)

    # ------------------------------------------------------------ setup
    def setup(self, song, chart, diff, speed, drum_stem_on):
        a = app()
        st = a.settings
        self.song, self.chart, self.diff = song, chart, diff
        offset = (chart.offset + song.delay_ms / 1000.0
                  + st["song_offsets"].get(song.key, 0) / 1000.0
                  + st["latency_ms"] / 1000.0)
        notes = chart.for_difficulty(diff)
        self.events = sorted((n.time + offset, st.pad_for_role(n.role), n.role) for n in notes)
        pad_roles = {}
        for role in ROLES:
            pad_roles.setdefault(st.pad_for_role(role), []).append(role)
        self.kit.pad_roles = pad_roles
        self.kit.lookahead = st["lookahead"]
        self.kit.set_notes(self.events)
        self._new_judge()

        if self.audio:
            self.audio.release()
        self.audio = a.backend.AudioPlayer(song.audio)
        if not drum_stem_on:
            for p in song.drum_stems:
                self.audio.set_volume(p, 0.0)
        last = self.events[-1][0] if self.events else 0.0
        self.end_t = max(last + 2.5, self.audio.duration or 0.0)
        self.progress.max = self.end_t

        self.clock = SongClock()
        self.speed = 1.0
        self.speed_sp.text = "%d%%" % round(speed * 100)
        self.set_speed(speed)
        self.title_lbl.text = "[b]%s[/b] · %s" % (song.title, diff)
        self._begin_from_top()

    def _new_judge(self):
        st = app().settings
        self.judge = Judge([(t, p) for t, p, _ in self.events], st["windows"], st["strict"])

    def _begin_from_top(self):
        self.audio.pause()
        self.audio.seek(0)
        self.audio_started = False
        self.clock.set(-LEAD_IN)
        self.clock.start()
        self.paused = False
        self.play_btn.text = "Pause"

    def on_enter(self, *a):
        app().backend.keep_screen_on(True)
        self._ev = Clock.schedule_interval(self.update, 0)

    def on_leave(self, *a):
        if self._ev:
            self._ev.cancel()
            self._ev = None
        if self.audio:
            self.audio.release()
            self.audio = None
        app().backend.keep_screen_on(False)

    # ------------------------------------------------------------ transport
    def toggle(self):
        if self.paused:
            self.paused = False
            self.clock.start()
            if self.audio_started:
                self.audio.play()
            self.play_btn.text = "Pause"
        else:
            self.pause()

    def pause(self):
        if self.paused or not self.audio:
            return
        self.paused = True
        self.audio.pause()
        self.clock.pause()
        self.play_btn.text = "Play"

    def seek(self, t):
        t = max(0.0, min(t, self.end_t - 0.5))
        self.audio.seek(t)
        self.clock.set(t)
        self.judge.seek(t)
        if not self.audio_started:
            self.audio_started = True
            if not self.paused:
                self.audio.play()

    def seek_rel(self, d):
        self.seek(self.clock.time() + d * self.speed)

    def restart(self):
        self._new_judge()
        self._begin_from_top()

    def set_speed(self, s):
        if s != 1.0 and not self.audio.set_speed(s):
            self.speed_sp.text = "100%"
            alert("Speed", "Slow-down needs Android 6 or newer\n(not available on desktop).")
            return
        if s == 1.0:
            self.audio.set_speed(1.0)
        self.speed = s
        self.clock.set_speed(s)

    def quit(self):
        app().go("song")

    def _progress_press(self, w, touch):
        if w.collide_point(*touch.pos):
            self._dragging = True

    def _progress_release(self, w, touch):
        if self._dragging:
            self._dragging = False
            self.seek(w.value)

    def _touch(self, w, touch):
        if w.collide_point(*touch.pos):
            pad = w.pad_at(*touch.pos)
            if pad:
                import time
                self.on_pad(pad, time.monotonic())
                return True

    # ------------------------------------------------------------ input
    def on_pad(self, pad, ts):
        if self.judge is None:
            return
        if self.paused:
            self.kit.flash(pad, "learn")
            return
        t = self.clock.time(at=ts)
        grade, _ = self.judge.hit(pad, t)
        self.kit.flash(pad, grade)
        if grade != "overhit":
            self.judge_lbl.text = grade.upper()

    def on_midi(self, kind, number, value, ts, pad):
        if pad:
            self.on_pad(pad, ts)

    # ------------------------------------------------------------ frame
    def update(self, dt):
        if not self.audio:
            return
        t = self.clock.time()
        if not self.paused:
            if not self.audio_started and t >= 0:
                self.audio.seek(0)
                self.audio.play()
                self.audio_started = True
            elif self.audio_started:
                self.audio.tick()
                self.clock.sync(self.audio.position())
                t = self.clock.time()
        for i in self.judge.update(t):
            self.kit.flash(self.events[i][1], "miss")
            self.judge_lbl.text = "[color=ff5555]MISS[/color]"
        self.kit.update(t)
        j = self.judge
        self.score_lbl.text = "[b]%d[/b]  x%d  combo %d  %.0f%%" % (
            j.score, j.multiplier, j.combo, j.accuracy * 100)
        if t < 0:
            self.judge_lbl.text = "Get ready… %d" % (int(-t) + 1)
        if not self._dragging:
            self.progress.value = max(0.0, t)
        if t >= self.end_t and not self.paused:
            self.finish()

    def finish(self):
        self.pause()
        app().show_results(self.song, self.diff, self.judge, self.speed)


# ====================================================================== results

class ResultsScreen(Screen):
    def __init__(self, **kw):
        super().__init__(**kw)
        root = BoxLayout(orientation="vertical", padding=dp(16), spacing=dp(8))
        self.text = label("", halign="center", font_size=sp(18))
        root.add_widget(self.text)
        self.cal_btn = btn("", self.apply_latency)
        root.add_widget(self.cal_btn)
        row = BoxLayout(size_hint_y=None, height=dp(56), spacing=dp(8))
        row.add_widget(btn("Songs", lambda: app().go("library"), height=dp(56)))
        row.add_widget(btn("Retry", self.retry, height=dp(56), background_color=ACCENT))
        root.add_widget(row)
        self.add_widget(root)
        self._suggest = 0

    def show(self, song, diff, judge, speed):
        self.song, self.diff, self.speed = song, diff, speed
        st = app().settings
        stars = judge.stars()
        new_best = False
        note = ""
        if judge.practice or speed != 1.0:
            note = "[color=aaaaaa](practice run: rewind or slow speed, not saved)[/color]"
        else:
            new_best = st.record_score(song.key, diff, judge.score, judge.accuracy, stars)
        c = judge.counts
        self.text.text = (
            "[b]%s[/b]  ·  %s\n\n[size=40sp][color=ffdd55]%s[/color][color=444444]%s[/color][/size]\n\n"
            "[b]%d[/b] points%s\naccuracy %.1f%%  ·  max combo %d\n\n"
            "perfect %d   good %d   ok %d   miss %d   extra hits %d\n%s"
            % (song.title, diff, "*" * stars, "*" * (5 - stars), judge.score,
               "  [color=ffdd55]NEW BEST[/color]" if new_best else "",
               judge.accuracy * 100, judge.max_combo,
               c["perfect"], c["good"], c["ok"], c["miss"], judge.overhits, note))
        err = judge.mean_error_ms()
        self._suggest = int(round(err))
        if abs(err) >= 12 and (c["perfect"] + c["good"] + c["ok"]) >= 20:
            self.cal_btn.disabled = False
            self.cal_btn.text = ("You hit %d ms %s on average. Tap to adjust latency"
                                 % (abs(err), "late" if err > 0 else "early"))
        else:
            self.cal_btn.disabled = True
            self.cal_btn.text = "Timing looks calibrated"

    def apply_latency(self):
        st = app().settings
        st["latency_ms"] = int(st["latency_ms"] + self._suggest)
        self.cal_btn.disabled = True
        self.cal_btn.text = "Latency is now %d ms" % st["latency_ms"]

    def retry(self):
        s = app().sm.get_screen("song")
        app().start_game(self.song, s.chart, self.diff, self.speed, s.stem_cb.active)


# ====================================================================== settings

class SettingsScreen(Screen):
    def __init__(self, **kw):
        super().__init__(**kw)
        self.built = False

    def on_pre_enter(self, *a):
        self.clear_widgets()
        st = app().settings
        root = BoxLayout(orientation="vertical", padding=dp(10), spacing=dp(6))
        sv = ScrollView()
        g = GridLayout(cols=1, spacing=dp(8), size_hint_y=None, padding=(0, 0, 0, dp(20)))
        g.bind(minimum_height=g.setter("height"))

        g.add_widget(label("[b]Song folders[/b] (one per line). Defaults are always scanned:\n"
                           "[size=12sp][color=aaaaaa]%s[/color][/size]"
                           % "\n".join(app().backend.default_song_dirs()),
                           size_hint_y=None, height=dp(120)))
        self.dirs = TextInput(text="\n".join(st["song_dirs"]), size_hint_y=None, height=dp(90))
        g.add_widget(self.dirs)
        if not app().backend.has_all_files_access():
            g.add_widget(btn("Allow reading song files (All files access)",
                             app().backend.request_storage))

        g.add_widget(label("[b]MIDI[/b]: %s" % (app().midi.status if app().midi else "unavailable"),
                           size_hint_y=None, height=dp(40)))
        g.add_widget(btn("Learn my pads (hit each pad when it blinks)",
                         lambda: app().go("learn")))
        g.add_widget(btn("Choose which pad plays which drum", lambda: app().go("mapping")))

        self.lat = self._slider(g, "Latency (ms)", -250, 250, st["latency_ms"], 1)
        self.vel = self._slider(g, "Ignore hits softer than (velocity)", 0, 60,
                                st["velocity_threshold"], 1)
        self.look = self._slider(g, "Note warning time (s)", 0.6, 3.0, st["lookahead"], 0.1)

        row = BoxLayout(size_hint_y=None, height=dp(48))
        row.add_widget(label("Timing windows"))
        self.win = Spinner(text=st["windows"], values=["normal", "lenient"],
                           size_hint_x=None, width=dp(130))
        row.add_widget(self.win)
        g.add_widget(row)

        row = BoxLayout(size_hint_y=None, height=dp(48))
        self.strict = CheckBox(active=st["strict"], size_hint_x=None, width=dp(48))
        row.add_widget(self.strict)
        row.add_widget(label("Extra hits break the combo"))
        g.add_widget(row)

        sv.add_widget(g)
        root.add_widget(sv)
        root.add_widget(btn("Save", self.save, background_color=ACCENT, height=dp(56)))
        self.add_widget(root)

    def _slider(self, parent, text, lo, hi, val, step):
        box = BoxLayout(orientation="vertical", size_hint_y=None, height=dp(70))
        lbl = label("")
        s = Slider(min=lo, max=hi, value=val, step=step)

        def upd(*_):
            v = s.value
            lbl.text = "%s: [b]%s[/b]" % (text, ("%.1f" % v) if step < 1 else int(v))
        s.bind(value=upd)
        upd()
        box.add_widget(lbl)
        box.add_widget(s)
        parent.add_widget(box)
        return s

    def save(self):
        st = app().settings
        st.data["song_dirs"] = [d.strip() for d in self.dirs.text.splitlines() if d.strip()]
        st.data["latency_ms"] = int(self.lat.value)
        st.data["velocity_threshold"] = int(self.vel.value)
        st.data["lookahead"] = round(float(self.look.value), 1)
        st.data["windows"] = self.win.text
        st.data["strict"] = bool(self.strict.active)
        st.save()
        app().rescan()
        app().go("library")


# ====================================================================== learn pads

class LearnScreen(Screen):
    """Hit each pad when it blinks; the app records the MIDI note it sends.

    This makes the app independent of the DD-75's note numbers, which
    change with the kit and with the "MIDI Note Number" function."""

    def __init__(self, **kw):
        super().__init__(**kw)
        root = BoxLayout(orientation="vertical", padding=dp(8), spacing=dp(6))
        self.msg = label("", halign="center", font_size=sp(18), size_hint_y=None, height=dp(60))
        root.add_widget(self.msg)
        self.kit = DrumKit()
        root.add_widget(self.kit)
        self.last = label("", halign="center", size_hint_y=None, height=dp(30),
                          color=(.7, .7, .7, 1))
        root.add_widget(self.last)
        row = BoxLayout(size_hint_y=None, height=dp(52), spacing=dp(6))
        row.add_widget(btn("Skip pad", self.next_pad, height=dp(52)))
        row.add_widget(btn("Clear this pad", self.clear_pad, height=dp(52)))
        row.add_widget(btn("Start over", self.start, height=dp(52)))
        row.add_widget(btn("Done", lambda: app().go("settings"), height=dp(52),
                           background_color=ACCENT))
        root.add_widget(row)
        self.add_widget(root)
        self._ev = None

    def on_enter(self, *a):
        self.start()
        self._ev = Clock.schedule_interval(lambda dt: self.kit.redraw(), 1 / 30.0)

    def on_leave(self, *a):
        if self._ev:
            self._ev.cancel()

    def start(self):
        self.i = 0
        self._show()

    def _show(self):
        if self.i < len(PAD_ORDER):
            pid = PAD_ORDER[self.i]
            self.kit.highlight = pid
            self.msg.text = "Hit the blinking pad: [b]%s[/b]  (%d/%d)" % (
                PADS[pid]["name"], self.i + 1, len(PAD_ORDER))
        else:
            self.kit.highlight = ""
            self.msg.text = "All set. Hit anything to test it, then tap Done."

    def next_pad(self):
        self.i += 1
        self._show()

    def clear_pad(self):
        if self.i < len(PAD_ORDER):
            app().settings.forget_pad(PAD_ORDER[self.i])
            self.last.text = "Cleared %s" % PADS[PAD_ORDER[self.i]]["name"]

    def on_midi(self, kind, number, value, ts, pad):
        if kind == "cc" and value < 64:
            return
        if self.i < len(PAD_ORDER):
            target = PAD_ORDER[self.i]
            app().settings.learn(kind, number, target)
            self.kit.flash(target, "perfect")
            self.last.text = "%s %d -> %s" % (kind, number, PADS[target]["name"])
            self.next_pad()
        else:
            p = app().settings.pad_for_midi(kind, number)
            if p:
                self.kit.flash(p, "perfect")
            self.last.text = "%s %d -> %s" % (kind, number, PADS[p]["name"] if p else "nothing")

    def on_pad(self, pad, ts):        # keyboard / touch while learning
        self.kit.flash(pad, "learn")


# ====================================================================== role mapping

class MappingScreen(Screen):
    def on_pre_enter(self, *a):
        self.clear_widgets()
        st = app().settings
        names = {PADS[p]["name"]: p for p in PAD_ORDER}
        root = BoxLayout(orientation="vertical", padding=dp(10), spacing=dp(6))
        root.add_widget(label("Which pad should each drum in the song go to?",
                              size_hint_y=None, height=dp(40)))
        g = GridLayout(cols=2, spacing=dp(6), size_hint_y=None)
        g.bind(minimum_height=g.setter("height"))
        for role in ROLES:
            g.add_widget(label(ROLE_LABELS[role], size_hint_y=None, height=dp(46)))
            sp_ = Spinner(text=PADS[st.pad_for_role(role)]["name"], values=list(names),
                          size_hint_y=None, height=dp(46))
            sp_.bind(text=lambda w, v, r=role: self._set(r, names[v]))
            g.add_widget(sp_)
        sv = ScrollView()
        sv.add_widget(g)
        root.add_widget(sv)
        root.add_widget(btn("Done", lambda: app().go("settings"), background_color=ACCENT))
        self.add_widget(root)

    def _set(self, role, pad):
        st = app().settings
        st.data["role_to_pad"][role] = pad
        st.save()
