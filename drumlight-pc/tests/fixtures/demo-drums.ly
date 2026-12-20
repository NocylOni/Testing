\version "2.24.0"
\header { title = "Demo Groove" composer = "DrumLight" tagline = ##f }
\paper { #(set-paper-size "a4") }
\score {
  \new DrumStaff \with { instrumentName = "Drums" }
  \drummode { \tempo 4 = 100 \time 4/4
    <cymc bd>8 hh8 <hh sn>8 hh8 <hh bd>8 hh8 <hh sn>8 hh8 |
    <hh bd>8 hh8 <hh sn>8 hh8 <hh bd>8 <hh bd>8 <hh sn>8 hh8 |
    <hh bd>8 hh8 <hh sn>8 hh8 <hh bd>8 hh8 <hh sn>8 hh8 |
    <hh bd>8 hh8 <hh sn>8 hh8 <hh bd>8 <hh bd>8 <hh sn>8 hh8 |
    <hh bd>8 hh8 <hh sn>8 hh8 <hh bd>8 hh8 <hh sn>8 hh8 |
    <hh bd>8 hh8 <hh sn>8 hh8 <hh bd>8 <hh bd>8 <hh sn>8 hh8 |
    <hh bd>8 hh8 <hh sn>8 hh8 <hh bd>8 hh8 <hh sn>8 hh8 |
    <hh bd>8 hh8 <hh sn>8 hh8 <sn bd>16 sn16 tomh16 tomh16 <tommh bd>16 tommh16 toml16 toml16 |
    <cymc bd>8 cymr8 <cymr sn>8 cymr8 <cymr bd>8 <cymr bd>8 <cymr sn>8 cymr8 |
    <cymr bd>8 cymr8 <cymr sn>8 cymr8 <cymr bd>8 cymr8 <cymr sn>8 cymr8 |
    <cymr bd>8 cymr8 <cymr sn>8 cymr8 <cymr bd>8 <cymr bd>8 <cymr sn>8 cymr8 |
    <cymr bd>8 cymr8 <cymr sn>8 cymr8 <cymr bd>8 cymr8 <cymr sn>8 cymr8 |
    <cymr bd>8 cymr8 <cymr sn>8 cymr8 <cymr bd>8 <cymr bd>8 <cymr sn>8 cymr8 |
    <cymr bd>8 cymr8 <cymr sn>8 cymr8 <cymr bd>8 cymr8 <cymr sn>8 cymr8 |
    <cymr bd>8 cymr8 <cymr sn>8 cymr8 <cymr bd>8 <cymr bd>8 <cymr sn>8 cymr8 |
    <hh bd>8 hh8 <hh sn>8 hh8 <sn bd>16 sn16 tomh16 tomh16 <tommh bd>16 tommh16 toml16 toml16 |
    <cymc bd>1 |
  \bar "|." }
  \layout { }
}
