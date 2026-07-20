# Living Knowledge Graph

A **dynamic, living knowledge graph** that updates itself continuously as new
information arrives — instead of being rebuilt from scratch. Think
**Maltego + Obsidian**: an investigative entity graph with wiki-style notes,
except it is *structured, timestamped, queryable, explainable and grounded*.

- **Ingests facts in real time** from conversations, documents, or agent output
- **Keeps the full history** of how knowledge changed — not just the latest state
- **Lets agents reason** about what is true *now* vs. what *used to be* true

Zero dependencies: Python 3.8+ standard library only (SQLite under the hood).

## The read-write loop

```
   New episode arrives (message, document, or agent output)
                        │
                        ▼
        Extract entities & relationships
        (parse text into candidate facts)
                        │
                        ▼
          Search the existing graph
        (find related nodes and edges)
                        │
                        ▼
            Conflicts with a fact?
              │               │
             no              yes
              │               │
              │        Invalidate old edge
              │       (mark expired, KEEP it)
              │               │
              ▼               ▼
         Write new edge   Write new edge
      (current timestamp) (supersedes old fact)
              │               │
              └───────┬───────┘
                      ▼
                 Graph grows
      (history preserved, nothing deleted)
```

## Core mechanism: temporal tracking with two clocks, not one

Every edge carries **both clocks**:

| Clock | Fields | Question it answers |
|---|---|---|
| **Valid time** | `valid_from` / `valid_to` | When was the fact true *in the world*? |
| **Record time** | `recorded_at` / `invalidated_at` | When did the *system* learn / stop believing it? |

Old facts are marked invalid, **never deleted**, so the graph keeps a full
audit trail of what changed, and when — you can time-travel both the world
and the system's beliefs.

## Quick start

```bash
# run the full demo (prints the loop in action, exports vault + explorer)
python examples/demo.py

# or drive it from the CLI (state persists in graph.db)
python -m living_graph ingest "Alice works at Acme Corp since 2019"
python -m living_graph ingest "Alice works at Globex since 2024"   # conflict!
python -m living_graph now                       # current beliefs
python -m living_graph at 2020-06-01             # valid time: true in the world then
python -m living_graph as-known 2026-01-01       # record time: believed by the system then
python -m living_graph bitemporal 2020-06-01 2026-01-01   # both clocks at once
python -m living_graph history Alice --predicate works_at # every version, ever
python -m living_graph explain <edge_id>         # grounding + audit story
python -m living_graph path Alice Bob            # link analysis: chain of facts
python -m living_graph merge "Robert Kane" "Bob Kane"  # entity resolution
python -m living_graph diff 2026-01-01           # what changed since (audit diff)
tail -f feed.txt | python -m living_graph watch  # real-time stream ingestion
python -m living_graph stats
python -m living_graph export-obsidian ./vault   # Obsidian-style markdown vault
python -m living_graph export-html graph.html    # Maltego-style interactive explorer
```

## Python API

```python
from living_graph import LivingGraph, Fact

g = LivingGraph("graph.db")            # ":memory:" for ephemeral

# episodes from any source enter the same loop
g.ingest("Alice works at Acme Corp since 2019", kind="message", source="chat")
g.ingest("Acme Corp acquired Initech in 2021", kind="document", source="filing")
g.ingest_facts([Fact("Sensor-7", "located_in", "Lab B")], source="agent:mapper")

report = g.ingest("Alice works at Globex since 2024")   # supersedes the old job
report.edges_invalidated                # the receipt: what this episode changed

g.now()                                 # what is true now
g.at("2020-06-01T00:00:00+00:00")       # valid-time travel (the world)
g.as_known_at("2026-01-01T00:00:00+00:00")  # record-time travel (the system's beliefs)
g.bitemporal(valid_time, record_time)   # both at once
g.history("Alice", "works_at")          # every version, current + expired
g.explain(edge_id)                      # grounded story: snippet, episodes,
                                        # both clocks, supersession chain

g.path("Alice", "Bob")                  # shortest chain of facts (Maltego-style)
g.path("Alice", "Bob", current_only=False)   # traverse expired history too
g.merge_entities("IBM", "Big Blue")     # entity resolution: alias or full merge
g.changes(since, until)                 # audit diff: learned / stopped believing
```

Every answer is **explainable and grounded**: an edge links back to the exact
episodes (with source + snippet) that asserted it, and to the edge that
superseded it.

## How conflicts are detected

- **Functional predicates** (`works_at`, `lives_in`, `located_in`, …): a
  subject holds one current value — a new object supersedes the old edge.
- **Inverse-functional predicates** (`ceo_of`, `spouse_of`, …): an object
  holds one current subject — a new CEO displaces the old one.
- **Non-functional predicates** (`acquired`, `founded`, `owns`, …) accumulate;
  nothing conflicts.
- **Reaffirmations** (same fact again) add provenance to the existing edge —
  no duplicate is written.
- **Negative facts** ("Alice left Acme") close the matching edge's valid time
  without writing a successor.
- **Supersession chain**: an invalidated edge stores `superseded_by`, so audits
  can walk fact lineage forever.

Predicate sets are configurable per graph
(`LivingGraph(functional_predicates=..., inverse_functional_predicates=...)`).

## Entity resolution

Two names can be declared the same entity — in text ("Robert Kane is also
known as Bob Kane") or explicitly (`merge_entities` / `living-graph merge`):

- If only one name has a node, the other becomes an **alias** that resolves to
  it in all future ingests and queries.
- If both have nodes, the absorbed node's edges are **repointed** onto the kept
  node, exact duplicate facts collapse into the oldest edge (provenance
  merged), and functional conflicts resolve in favor of the most recently
  learned fact — losers are invalidated with a supersession link, never
  deleted, so the audit trail survives the merge.

## Link analysis & audit diffs

- `path(a, b)` — Maltego-style: the shortest chain of facts connecting two
  entities (BFS, either direction per hop). `current_only=False` traverses
  expired edges too, answering "were these ever connected?"
- `changes(since, until)` — a record-time diff: every edge the system learned
  and every edge it stopped believing inside the window. This is the audit
  trail as a first-class query.
- `watch` (CLI) — pipe a stream in (`tail -f`, another agent's stdout); every
  line becomes an episode, with a live receipt of writes/invalidations.

## Extraction is pluggable

The default `RuleBasedExtractor` parses text with dependency-free patterns
(`X works at Y`, `X is the CEO of Y`, `X moved to Y`, "since 2019" /
"until 2023" / "on 2024-03-01" temporal hints, …). For production, swap in an
LLM: anything implementing `extract(episode) -> list[Fact]` works, e.g. via
`CallableExtractor(my_llm_fn)`. Structured facts from other agents skip
extraction entirely with `ingest_facts`.

## Exports

- **Obsidian vault** (`export-obsidian`): one markdown note per entity with
  `[[wikilinks]]`, current facts on top, struck-through expired facts with both
  clocks below, and an episode provenance list. Open the folder in Obsidian and
  its graph view lights up.
- **Interactive explorer** (`export-html`): a single self-contained HTML file —
  force-directed Maltego-style canvas, click a node for its fact panel, and a
  **"as known at" time slider** that scrubs through record time to replay how
  the system's knowledge evolved. Expired edges render dashed red.

## Layout

```
living_graph/
  models.py     # Episode, Fact, Node, bitemporal Edge, IngestReport
  store.py      # append-only SQLite store + temporal queries (both clocks)
  extractor.py  # rule-based extraction, temporal hints, pluggable protocol
  engine.py     # the read-write loop: extract → search → conflict → invalidate/write
  export.py     # Obsidian vault + self-contained HTML explorer
  cli.py        # command-line interface
examples/demo.py
tests/test_living_graph.py
```

## Tests

```bash
python -m unittest discover -s tests -v
```

## Design notes & limits

- **Append-only**: rows are inserted and later *closed* (`valid_to`,
  `invalidated_at`, `superseded_by`) — never deleted.
- Valid-time queries use the latest belief; a superseded fact still counts as
  historically true for its closed interval. A fact retracted as
  *never-true* is representable as an empty interval (`valid_to == valid_from`).
- When invalidation closes an open-ended `valid_to`, that is flagged in the
  edge's attrs so **bitemporal** queries can reconstruct the open-ended belief
  the system actually held at earlier record times.
- Timestamps are second-precision ISO-8601 UTC strings.
- Entity identity is by normalized name plus explicit aliases/merges; fuzzy
  matching and an embedding index over node labels for semantic graph search
  are natural extension points.
