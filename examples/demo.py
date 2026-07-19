"""End-to-end demo of the living knowledge graph.

Feeds a stream of episodes (messages, documents, agent outputs) into the
graph, prints what each ingest cycle did, then shows the four temporal query
modes and a full explanation of one superseded fact. Finally exports an
Obsidian vault and the interactive HTML explorer.

Run:  python examples/demo.py
"""

import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from living_graph import Fact, LivingGraph  # noqa: E402
from living_graph.export import export_html, export_obsidian  # noqa: E402
from living_graph.models import utcnow  # noqa: E402

OUT = os.path.join(os.path.dirname(__file__), "out")
os.makedirs(OUT, exist_ok=True)

g = LivingGraph(os.path.join(OUT, "demo.db"))

EPISODES = [
    ("message", "chat:analyst",
     "Alice Meyer works at Acme Corp since 2018. Acme Corp is based in Berlin."),
    ("document", "filing:2020-annual-report",
     "Carol Danvers is the CEO of Acme Corp. Acme Corp acquired Initech in 2020."),
    ("message", "chat:analyst",
     "Bob Stone lives in Paris. Bob Stone works at Globex."),
    ("agent_output", "agent:web-monitor",
     "Acme Corp partnered with Globex. Globex is based in Lyon."),
    # ... time passes; the world changes ...
    ("message", "chat:analyst",
     "Alice Meyer works at Globex since 2022."),          # supersedes Acme job
    ("document", "filing:press-release",
     "Dana Reyes is the CEO of Acme Corp since 2023."),   # supersedes Carol
    ("message", "chat:analyst",
     "Bob Stone moved to Lisbon."),                       # supersedes Paris
    ("message", "chat:analyst",
     "Bob Stone left Globex."),                           # ends a fact, no successor
]


def show(title):
    print(f"\n=== {title} " + "=" * max(0, 60 - len(title)))


show("INGESTING EPISODES (the read-write loop)")
checkpoint = None
for i, (kind, source, text) in enumerate(EPISODES):
    if i == 4:  # snapshot the system's beliefs before the world changes
        checkpoint = utcnow()
        time.sleep(1.1)
    r = g.ingest(text, kind=kind, source=source)
    print(f"\n[{kind} from {source}] {text!r}")
    print(f"  facts extracted : {r.facts_extracted}")
    for eid in r.edges_written:
        print(f"  + wrote        : {g.render_edge(g.store.get_edge(eid))}")
    for eid in r.edges_invalidated:
        print(f"  x invalidated  : {g.render_edge(g.store.get_edge(eid))}")
    for eid in r.edges_reaffirmed:
        print(f"  = reaffirmed   : {g.render_edge(g.store.get_edge(eid))}")

# Structured facts from another agent — same loop, no text parsing needed.
r = g.ingest_facts(
    [Fact(subject="Globex", predicate="uses", object="Kubernetes", confidence=1.0)],
    source="agent:infra-scanner",
)
print(f"\n[structured facts from agent:infra-scanner]")
for eid in r.edges_written:
    print(f"  + wrote        : {g.render_edge(g.store.get_edge(eid))}")

show("WHAT IS TRUE NOW")
for e in g.now():
    print(f"  {g.render_edge(e)}")

show("VALID TIME: what was true in the world in mid-2019")
for e in g.at("2019-06-01T00:00:00+00:00"):
    print(f"  {g.render_edge(e)}   (valid {e.valid_from[:10]} → {(e.valid_to or 'now')[:10]})")

show("RECORD TIME: what the system believed at the checkpoint")
for e in g.as_known_at(checkpoint):
    print(f"  {g.render_edge(e)}")

show("HISTORY: every version of Alice Meyer's employment (nothing deleted)")
for e in g.history("Alice Meyer", "works_at"):
    print(f"  {g.render_edge(e)}")
    print(f"    valid {e.valid_from[:10]} → {(e.valid_to or 'now')[:10]}"
          f" | learned {e.recorded_at}"
          + (f" | invalidated {e.invalidated_at}" if e.invalidated_at else ""))

show("EXPLAIN: grounding for the superseded fact")
old = g.history("Alice Meyer", "works_at")[0]
print(json.dumps(g.explain(old.id), indent=2))

show("GRAPH STATS (history preserved — the graph only grows)")
print(json.dumps(g.store.stats(), indent=2))

show("EXPORTS")
n = export_obsidian(g, os.path.join(OUT, "vault"))
print(f"  Obsidian vault : {n} notes -> examples/out/vault/")
export_html(g, os.path.join(OUT, "graph.html"))
print("  HTML explorer  : examples/out/graph.html (open in a browser,"
      " scrub the time slider)")

g.close()
