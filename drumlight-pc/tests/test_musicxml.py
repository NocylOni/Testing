import os
import sys
import zipfile

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from drumpc import musicxml
from drumpc.chart import CRASH, HHPEDAL, HIHAT, KICK, RIDE, SNARE, TOM1, TOM3


def note(step, octave, dur, head=None, chord=False, voice=1, extra="", inst=None):
    return ("<note>%s<unpitched><display-step>%s</display-step><display-octave>%d</display-octave></unpitched>"
            "<duration>%d</duration>%s<voice>%d</voice>%s%s</note>"
            % ("<chord/>" if chord else "", step, octave, dur,
               '<instrument id="%s"/>' % inst if inst else "", voice,
               "<notehead>%s</notehead>" % head if head else "", extra))


def rest(dur, voice=1):
    return "<note><rest/><duration>%d</duration><voice>%d</voice></note>" % (dur, voice)


def groove_bar():
    """8th hi-hats, kick 1 & 3, snare 2 & 4. divisions=2 (8th = 1)."""
    hands = ""
    for i in range(8):
        hands += note("G", 5, 1, head="x", chord=False)
        if i in (2, 6):
            hands += note("C", 5, 1, chord=True)
    feet = note("F", 4, 4, voice=2) + note("F", 4, 4, voice=2)
    return hands + "<backup><duration>8</duration></backup>" + feet


def score(measures, tempo=120, extra_part_list="", attrs=True):
    body = ""
    for i, m in enumerate(measures):
        head = ""
        if i == 0 and attrs:
            head = ("<attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time>"
                    "<clef><sign>percussion</sign></clef></attributes>")
            if tempo:
                head += '<direction><sound tempo="%s"/></direction>' % tempo
        if isinstance(m, tuple):
            m, mattr = m
        else:
            mattr = ""
        body += '<measure number="%d"%s>%s%s</measure>' % (i + 1, mattr, head, m)
    return ('<?xml version="1.0"?><score-partwise version="4.0"><part-list>'
            '<score-part id="P1"><part-name>Drumset</part-name>%s</score-part></part-list>'
            '<part id="P1">%s</part></score-partwise>' % (extra_part_list, body))


def write(tmp_path, xml, name="s.musicxml"):
    p = tmp_path / name
    p.write_text(xml)
    return str(p)


def roles_at(sc, t, eps=1e-3):
    return sorted(n.role for n in sc.notes if abs(n.time - t) < eps)


def test_groove_two_voices(tmp_path):
    sc = musicxml.parse(write(tmp_path, score([groove_bar()])))
    assert sc.tempo_found and sc.bpm == 120
    assert len(sc.notes) == 8 + 2 + 2
    assert roles_at(sc, 0.0) == [HIHAT, KICK]
    assert roles_at(sc, 0.5) == [HIHAT, SNARE]       # beat 2 at 120 bpm
    assert roles_at(sc, 1.0) == [HIHAT, KICK]
    assert roles_at(sc, 1.25) == [HIHAT]


def test_repeats_and_endings(tmp_path):
    a = note("C", 5, 8)                        # snare whole note: "A"
    b = note("F", 4, 8)                        # kick: "B"
    c = note("A", 5, 8, head="x")              # crash: "C" (2nd ending)
    d = note("G", 5, 8, head="x")              # hihat: "D" (after)
    bars = [
        a,
        (b, ""),
        c,
        d,
    ]
    xml = score(bars)
    # bar 2: forward repeat; bar 3 is the 1st ending with backward repeat;
    # then bar 4 is the 2nd ending. Build by hand for the barlines.
    xml = xml.replace('<measure number="2">',
                      '<measure number="2"><barline location="left"><repeat direction="forward"/></barline>')
    xml = xml.replace('<measure number="3">',
                      '<measure number="3"><barline location="left"><ending number="1" type="start"/></barline>')
    xml = xml.replace(note("A", 5, 8, head="x") + "</measure>",
                      note("A", 5, 8, head="x") + '<barline location="right"><ending number="1" type="stop"/>'
                      '<repeat direction="backward"/></barline></measure>')
    xml = xml.replace('<measure number="4">',
                      '<measure number="4"><barline location="left"><ending number="2" type="start"/></barline>')
    sc = musicxml.parse(write(tmp_path, xml))
    # played: A B C(1st) B D(2nd)
    assert [n.role for n in sc.notes] == [SNARE, KICK, CRASH, KICK, HIHAT]
    assert [round(t, 3) for t in sc.measure_times] == [0, 2, 4, 6, 8]


def test_simile_bars(tmp_path):
    bars = [groove_bar(),
            ('<attributes><measure-style><measure-repeat type="start">1</measure-repeat>'
             '</measure-style></attributes>' + rest(8), ""),
            rest(8),
            ('<attributes><measure-style><measure-repeat type="stop"/></measure-style></attributes>'
             + note("A", 5, 8, head="x"), "")]
    sc = musicxml.parse(write(tmp_path, score(bars)))
    per_bar = [len([n for n in sc.notes if s <= n.time < s + 2]) for s in (0, 2, 4, 6)]
    assert per_bar == [12, 12, 12, 1]


def test_da_capo_al_fine(tmp_path):
    bars = [note("C", 5, 8),
            note("F", 4, 8) + '<direction><direction-type><words>Fine</words></direction-type></direction>',
            note("A", 5, 8, head="x") + '<direction><sound dacapo="yes"/></direction>']
    sc = musicxml.parse(write(tmp_path, score(bars)))
    assert [n.role for n in sc.notes] == [SNARE, KICK, CRASH, SNARE, KICK]


def test_tempo_change_and_default(tmp_path):
    bars = [note("C", 5, 8), '<direction><sound tempo="60"/></direction>' + note("C", 5, 4) + note("C", 5, 4)]
    sc = musicxml.parse(write(tmp_path, score(bars, tempo=120)))
    assert [round(n.time, 3) for n in sc.notes] == [0.0, 2.0, 4.0]
    sc2 = musicxml.parse(write(tmp_path, score([note("C", 5, 8)], tempo=None), "b.musicxml"))
    assert not sc2.tempo_found and sc2.bpm == 120


def test_metronome_mark(tmp_path):
    d = ('<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>90</per-minute>'
         '</metronome></direction-type></direction>')
    sc = musicxml.parse(write(tmp_path, score([d + note("C", 5, 4) + note("C", 5, 4)], tempo=None)))
    assert sc.tempo_found and sc.bpm == 90
    assert round(sc.notes[1].time, 4) == round(60 / 90 * 2, 4)


def test_midi_unpitched_beats_position(tmp_path):
    inst = ('<score-instrument id="P1-I52"><instrument-name>Ride</instrument-name></score-instrument>'
            '<midi-instrument id="P1-I52"><midi-channel>10</midi-channel><midi-unpitched>52</midi-unpitched>'
            '</midi-instrument>')
    # GM 51 (unpitched 52) is ride even though it's written where a hi-hat would be
    sc = musicxml.parse(write(tmp_path, score([note("G", 5, 8, head="x", inst="P1-I52")],
                                              extra_part_list=inst)))
    assert sc.notes[0].role == RIDE


def test_mxl_zip(tmp_path):
    xml = score([groove_bar()])
    p = tmp_path / "s.mxl"
    with zipfile.ZipFile(p, "w") as z:
        z.writestr("META-INF/container.xml",
                   '<container><rootfiles><rootfile full-path="score.xml"/></rootfiles></container>')
        z.writestr("score.xml", xml)
    assert len(musicxml.parse(str(p)).notes) == 12


def test_ties_grace_accent_ghost_roll(tmp_path):
    m = (note("A", 5, 4, head="x", extra='<tie type="start"/>')
         + note("A", 5, 4, head="x", extra='<tie type="stop"/>')                 # no retrigger
         + '<note><grace/><unpitched><display-step>C</display-step><display-octave>5</display-octave>'
           '</unpitched><voice>1</voice></note>'                                    # flam grace
         + note("C", 5, 2, extra="<notations><articulations><accent/></articulations></notations>")
         + note("C", 5, 2).replace(
             "</voice>", '</voice><notehead parentheses="yes">normal</notehead>', 1)
         + note("C", 5, 4, extra='<notations><ornaments><tremolo type="single">2</tremolo></ornaments></notations>'))
    sc = musicxml.parse(write(tmp_path, score([m])))
    roles = [n.role for n in sc.notes]
    assert roles.count(CRASH) == 1
    sn = [n for n in sc.notes if n.role == SNARE]
    assert sn[0].velocity == musicxml.ACCENT_VEL
    assert sn[1].velocity == musicxml.GHOST_VEL
    # duration 4 at divisions 2 is a half note; 2 tremolo marks = 16ths -> 8 strokes
    roll = sn[2:]
    assert len(roll) == 8
    assert round(roll[1].time - roll[0].time, 4) == 0.125      # a 16th at 120 bpm


def test_position_map():
    r = musicxml.role_from_position
    assert r("F", 4, "normal") == KICK
    assert r("D", 4, "x") == HHPEDAL
    assert r("C", 5, "normal") == SNARE
    assert r("E", 5, "normal") == TOM1
    assert r("A", 4, "normal") == TOM3
    assert r("F", 5, "x") == RIDE
    assert r("G", 5, "x") == HIHAT
    assert r("A", 5, "x") == CRASH


def test_no_drums_raises(tmp_path):
    xml = ('<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part>'
           '<score-part id="P2"><part-name>Bass</part-name></score-part></part-list>'
           '<part id="P1"><measure number="1"><note><pitch><step>C</step><octave>4</octave></pitch>'
           '<duration>4</duration></note></measure></part>'
           '<part id="P2"><measure number="1"><note><pitch><step>C</step><octave>2</octave></pitch>'
           '<duration>4</duration></note></measure></part></score-partwise>')
    with pytest.raises(ValueError):
        musicxml.parse(write(tmp_path, xml))


def parse_string(xml, tmp_path=None):
    import tempfile
    d = tempfile.mkdtemp()
    p = os.path.join(d, "s.musicxml")
    with open(p, "w") as f:
        f.write(xml)
    return musicxml.parse(p)


class TestAudiverisStyle:
    """Audiveris 5.11 numbers <midi-unpitched> as the plain GM key (46 = open
    hi-hat), unlike the spec's GM+1. Instrument names must win."""

    def test_names_beat_numbers(self):
        insts = [("I36", "Bass_Drum_1", 36), ("I38", "Acoustic_Snare", 38),
                 ("I46", "Open_Hi_Hat", 46), ("I42", "Closed_Hi_Hat", 42),
                 ("I48", "Hi_Mid_Tom", 48), ("I45", "Low_Tom", 45)]
        part_list = "".join('<score-instrument id="P1-%s"><instrument-name>%s</instrument-name></score-instrument>'
                            % (i, n) for i, n, _ in insts)
        part_list += "".join('<midi-instrument id="P1-%s"><midi-channel>10</midi-channel>'
                             '<midi-unpitched>%d</midi-unpitched></midi-instrument>' % (i, m) for i, _, m in insts)
        # positions deliberately misleading (as Audiveris reported hi-hats at E5)
        notes = "".join(
            '<note><unpitched><display-step>E</display-step><display-octave>5</display-octave></unpitched>'
            '<duration>1</duration><instrument id="P1-%s"/><voice>1</voice><type>quarter</type></note>' % i
            for i, _, _ in insts[:4])
        notes += ('<note><unpitched><display-step>E</display-step><display-octave>5</display-octave></unpitched>'
                  '<duration>1</duration><instrument id="P1-I48"/><voice>1</voice><type>quarter</type></note>'
                  '<note><unpitched><display-step>E</display-step><display-octave>5</display-octave></unpitched>'
                  '<duration>1</duration><instrument id="P1-I45"/><voice>1</voice><type>quarter</type></note>')
        xml = ('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Voice</part-name>%s'
               '</score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions>'
               '<time><beats>6</beats><beat-type>4</beat-type></time><clef><sign>percussion</sign></clef>'
               '</attributes>%s</measure></part></score-partwise>' % (part_list, notes))
        sc = parse_string(xml)
        assert [n.role for n in sc.notes] == ["kick", "snare", "hihat", "hihat", "tom1", "tom2"]

    def test_spec_numbering_without_names(self):
        xml = ('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Drums</part-name>'
               '<midi-instrument id="P1-X"><midi-unpitched>52</midi-unpitched></midi-instrument>'
               '</score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions>'
               '<clef><sign>percussion</sign></clef></attributes>'
               '<note><unpitched><display-step>C</display-step><display-octave>5</display-octave></unpitched>'
               '<duration>4</duration><instrument id="P1-X"/><type>whole</type></note></measure></part></score-partwise>')
        assert parse_string(xml).notes[0].role == "ride"   # 52 = GM 51 + 1
