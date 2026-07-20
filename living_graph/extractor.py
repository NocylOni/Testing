"""Extraction: parse an episode's text into candidate facts.

The default extractor is rule-based (regex patterns over sentences) so the
framework runs with zero dependencies. The `Extractor` protocol is the seam
where an LLM-backed extractor plugs in: anything that maps an Episode to a
list of Facts works.

Temporal hints inside a sentence ("since 2019", "on 2024-03-01", "until 2023")
are parsed into valid-time bounds, so facts can carry world-time that differs
from the moment the system learned them.
"""

from __future__ import annotations

import re
from typing import Callable, List, Optional, Protocol, Tuple

from .models import Episode, Fact

# Proper-noun-ish phrase: sequences of capitalized words (allows &, ., ', -)
ENTITY = r"([A-Z][\w.'&-]*(?:\s+(?:of|the|and|for|de|van|von|[A-Z][\w.'&-]*))*)"

# predicate name, functional?, subject type, object type, negative polarity?
PATTERNS: List[Tuple[re.Pattern, str, bool, str, str, bool]] = [
    (re.compile(ENTITY + r"\s+(?:works?|is working)\s+(?:at|for)\s+" + ENTITY),
     "works_at", True, "person", "organization", False),
    (re.compile(ENTITY + r"\s+(?:no longer works (?:at|for)|left|quit|resigned from|departed)\s+" + ENTITY),
     "works_at", True, "person", "organization", True),
    (re.compile(ENTITY + r"\s+joined\s+" + ENTITY),
     "works_at", True, "person", "organization", False),
    (re.compile(ENTITY + r"\s+is\s+(?:now\s+)?the\s+([A-Za-z][A-Za-z ]{0,30}?)\s+(?:of|at)\s+" + ENTITY),
     "__role__", True, "person", "organization", False),
    (re.compile(ENTITY + r"\s+(?:lives?|resides?)\s+in\s+" + ENTITY),
     "lives_in", True, "person", "place", False),
    (re.compile(ENTITY + r"\s+(?:moved|relocated)\s+to\s+" + ENTITY),
     "lives_in", True, "person", "place", False),
    (re.compile(ENTITY + r"\s+is\s+(?:based|located|headquartered)\s+in\s+" + ENTITY),
     "located_in", True, "organization", "place", False),
    (re.compile(ENTITY + r"\s+(?:acquired|bought)\s+" + ENTITY),
     "acquired", False, "organization", "organization", False),
    (re.compile(ENTITY + r"\s+(?:owns|controls)\s+" + ENTITY),
     "owns", False, "entity", "entity", False),
    (re.compile(ENTITY + r"\s+(?:married|is married to)\s+" + ENTITY),
     "spouse_of", True, "person", "person", False),
    (re.compile(ENTITY + r"\s+(?:founded|co-founded|created|started)\s+" + ENTITY),
     "founded", False, "person", "organization", False),
    (re.compile(ENTITY + r"\s+(?:invested in|funds|funded)\s+" + ENTITY),
     "invested_in", False, "entity", "organization", False),
    (re.compile(ENTITY + r"\s+(?:uses?|runs on|is built on)\s+" + ENTITY),
     "uses", False, "entity", "technology", False),
    (re.compile(ENTITY + r"\s+(?:partners?|partnered)\s+with\s+" + ENTITY),
     "partner_of", False, "organization", "organization", False),
    (re.compile(ENTITY + r"\s+(?:reports?)\s+to\s+" + ENTITY),
     "reports_to", True, "person", "person", False),
    (re.compile(ENTITY + r"\s+is\s+an?\s+([a-z][a-z ]{1,30}?[a-z])\b"),
     "is_a", False, "entity", "concept", False),
    # Identity assertions: handled specially by the engine (alias/merge),
    # they never become edges.
    (re.compile(ENTITY + r"\s+(?:is also known as|is the same as|aka|a\.k\.a\.)\s+" + ENTITY),
     "same_as", False, "entity", "entity", False),
]

# Predicates for which a subject can hold only ONE current value; a new value
# for the same (subject, predicate) contradicts — and supersedes — the old one.
FUNCTIONAL_PREDICATES = {
    name for _, name, functional, _, _, _ in PATTERNS if functional
} | {"ceo_of", "cto_of", "coo_of", "president_of", "chairman_of", "based_in"}

# Predicates where the OBJECT can have only one current subject: an org has
# one CEO, so a new "Dana ceo_of Acme" contradicts a standing
# "Carol ceo_of Acme" even though the subjects differ.
INVERSE_FUNCTIONAL_PREDICATES = {
    "ceo_of", "cto_of", "coo_of", "cfo_of", "president_of",
    "chairman_of", "chairperson_of", "spouse_of",
}

_SINCE = re.compile(r"\bsince\s+(\d{4}(?:-\d{2}(?:-\d{2})?)?)", re.I)
_ON = re.compile(r"\b(?:on|as of)\s+(\d{4}-\d{2}-\d{2})", re.I)
_IN_YEAR = re.compile(r"\bin\s+((?:19|20)\d{2})\b", re.I)
_UNTIL = re.compile(r"\buntil\s+(\d{4}(?:-\d{2}(?:-\d{2})?)?)", re.I)


def _expand_date(raw: str, end: bool = False) -> str:
    """'2019' -> '2019-01-01T00:00:00+00:00' (or year end when closing a range)."""
    parts = raw.split("-")
    if len(parts) == 1:
        raw = f"{raw}-12-31" if end else f"{raw}-01-01"
    elif len(parts) == 2:
        raw = f"{raw}-01"
    return raw + "T00:00:00+00:00"


def parse_temporal_hints(sentence: str) -> Tuple[Optional[str], Optional[str]]:
    """Extract (valid_from, valid_to) hints from a sentence, if any."""
    valid_from = valid_to = None
    if m := _SINCE.search(sentence):
        valid_from = _expand_date(m.group(1))
    elif m := _ON.search(sentence):
        valid_from = _expand_date(m.group(1))
    elif m := _IN_YEAR.search(sentence):
        valid_from = _expand_date(m.group(1))
    if m := _UNTIL.search(sentence):
        valid_to = _expand_date(m.group(1), end=True)
    return valid_from, valid_to


class Extractor(Protocol):
    def extract(self, episode: Episode) -> List[Fact]: ...


class RuleBasedExtractor:
    """Zero-dependency pattern extractor. Swap in an LLM extractor for prod."""

    def __init__(self, extra_patterns: Optional[list] = None) -> None:
        self.patterns = PATTERNS + (extra_patterns or [])

    def extract(self, episode: Episode) -> List[Fact]:
        facts: List[Fact] = []
        seen = set()
        for sentence in re.split(r"[.;\n]+", episode.content):
            sentence = sentence.strip()
            if not sentence:
                continue
            valid_from, valid_to = parse_temporal_hints(sentence)
            for pattern, predicate, _functional, stype, otype, negative in self.patterns:
                for m in pattern.finditer(sentence):
                    groups = m.groups()
                    if predicate == "__role__":
                        subject, role, obj = groups
                        pred = "_".join(role.lower().split()) + "_of"
                        stype_, otype_ = stype, otype
                    else:
                        subject, obj = groups[0], groups[-1]
                        pred, stype_, otype_ = predicate, stype, otype
                    subject, obj = subject.strip(), obj.strip()
                    if not subject or not obj or subject.lower() == obj.lower():
                        continue
                    dedupe = (subject.lower(), pred, obj.lower(), negative)
                    if dedupe in seen:
                        continue
                    seen.add(dedupe)
                    facts.append(Fact(
                        subject=subject,
                        predicate=pred,
                        object=obj,
                        subject_type=stype_,
                        object_type=otype_,
                        valid_from=valid_from,
                        valid_to=valid_to,
                        polarity=not negative,
                        snippet=sentence,
                    ))
        return facts


class CallableExtractor:
    """Adapter: wrap any function (e.g. an LLM call) as an Extractor."""

    def __init__(self, fn: Callable[[Episode], List[Fact]]) -> None:
        self.fn = fn

    def extract(self, episode: Episode) -> List[Fact]:
        return self.fn(episode)
