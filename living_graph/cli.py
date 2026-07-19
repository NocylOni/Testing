"""Command-line interface for the living knowledge graph.

Examples
--------
  python -m living_graph ingest "Alice works at Acme Corp since 2019"
  python -m living_graph ingest --source hr-system --kind document "Alice joined Globex"
  python -m living_graph now
  python -m living_graph at 2020-06-01
  python -m living_graph as-known 2026-01-01T00:00:00+00:00
  python -m living_graph history Alice --predicate works_at
  python -m living_graph neighbors "Acme Corp"
  python -m living_graph explain e_ab12cd34ef56
  python -m living_graph stats
  python -m living_graph export-obsidian ./vault
  python -m living_graph export-html graph.html
"""

from __future__ import annotations

import argparse
import json
import sys

from .engine import LivingGraph
from .export import export_html, export_obsidian
from .models import Fact


def _norm_time(t: str) -> str:
    """Allow bare dates on the CLI: 2020-06-01 -> 2020-06-01T00:00:00+00:00."""
    return t if "T" in t else t + "T00:00:00+00:00"


def _print_edges(graph: LivingGraph, edges) -> None:
    if not edges:
        print("(no facts)")
        return
    for e in edges:
        print(f"  [{e.id}] {graph.render_edge(e)}")
        print(
            f"      valid {e.valid_from} → {e.valid_to or 'now'}"
            f" | learned {e.recorded_at}"
            + (f" | invalidated {e.invalidated_at}" if e.invalidated_at else "")
        )


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        prog="living_graph", description="Dynamic living knowledge graph"
    )
    parser.add_argument("--db", default="graph.db", help="SQLite file (default: graph.db)")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("ingest", help="ingest a free-text episode")
    p.add_argument("text")
    p.add_argument("--kind", default="message",
                   choices=["message", "document", "agent_output"])
    p.add_argument("--source", default="cli")
    p.add_argument("--occurred-at", help="valid-time hint for the whole episode")

    p = sub.add_parser("ingest-facts", help="ingest structured facts from a JSON file")
    p.add_argument("path", help='JSON list: [{"subject","predicate","object",...}]')
    p.add_argument("--source", default="structured")

    sub.add_parser("now", help="facts believed true right now")

    p = sub.add_parser("at", help="facts true in the world at a valid time")
    p.add_argument("time")

    p = sub.add_parser("as-known", help="facts the system believed at a record time")
    p.add_argument("time")

    p = sub.add_parser("bitemporal", help="belief at record time about a valid time")
    p.add_argument("valid_time")
    p.add_argument("record_time")

    p = sub.add_parser("history", help="all versions of facts about a subject")
    p.add_argument("subject")
    p.add_argument("--predicate")

    p = sub.add_parser("neighbors", help="connected entities")
    p.add_argument("label")
    p.add_argument("--all", action="store_true", help="include expired edges")

    p = sub.add_parser("explain", help="ground an edge: temporal story + sources")
    p.add_argument("edge_id")

    sub.add_parser("stats", help="graph size and growth counters")

    p = sub.add_parser("export-obsidian", help="write markdown vault")
    p.add_argument("dir")

    p = sub.add_parser("export-html", help="write self-contained interactive explorer")
    p.add_argument("path")

    args = parser.parse_args(argv)
    graph = LivingGraph(args.db)

    try:
        if args.cmd == "ingest":
            report = graph.ingest(
                args.text, kind=args.kind, source=args.source,
                occurred_at=_norm_time(args.occurred_at) if args.occurred_at else None,
            )
            print(json.dumps(report.to_dict(), indent=2))
        elif args.cmd == "ingest-facts":
            with open(args.path, encoding="utf-8") as f:
                raw = json.load(f)
            facts = [Fact(**item) for item in raw]
            report = graph.ingest_facts(facts, source=args.source)
            print(json.dumps(report.to_dict(), indent=2))
        elif args.cmd == "now":
            _print_edges(graph, graph.now())
        elif args.cmd == "at":
            _print_edges(graph, graph.at(_norm_time(args.time)))
        elif args.cmd == "as-known":
            _print_edges(graph, graph.as_known_at(_norm_time(args.time)))
        elif args.cmd == "bitemporal":
            _print_edges(graph, graph.bitemporal(
                _norm_time(args.valid_time), _norm_time(args.record_time)))
        elif args.cmd == "history":
            _print_edges(graph, graph.history(args.subject, args.predicate))
        elif args.cmd == "neighbors":
            pairs = graph.neighbors(args.label, current_only=not args.all)
            if not pairs:
                print("(no neighbors)")
            for edge, other in pairs:
                print(f"  [{edge.id}] {graph.render_edge(edge)}")
        elif args.cmd == "explain":
            print(json.dumps(graph.explain(args.edge_id), indent=2))
        elif args.cmd == "stats":
            print(json.dumps(graph.store.stats(), indent=2))
        elif args.cmd == "export-obsidian":
            n = export_obsidian(graph, args.dir)
            print(f"wrote {n} notes to {args.dir}/")
        elif args.cmd == "export-html":
            path = export_html(graph, args.path)
            print(f"wrote {path}")
    finally:
        graph.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
