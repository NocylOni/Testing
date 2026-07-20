"""The living-graph read-write loop.

    New episode arrives (message, document, agent output)
        -> extract entities & relationships (candidate facts)
        -> search the existing graph for related nodes and edges
        -> conflict with an existing fact?
              no  -> write new edge (with current timestamps)
              yes -> invalidate old edge (mark expired, keep it)
                     write new edge (supersedes the old fact)
        -> graph grows (history preserved, nothing deleted)
"""

from __future__ import annotations

from typing import Dict, Iterable, List, Optional

from .extractor import (
    FUNCTIONAL_PREDICATES,
    INVERSE_FUNCTIONAL_PREDICATES,
    Extractor,
    RuleBasedExtractor,
)
from .models import Edge, Episode, Fact, IngestReport, Node, new_id, utcnow
from .store import GraphStore


class LivingGraph:
    """Facade over the store + extractor implementing the ingest loop."""

    def __init__(
        self,
        path: str = ":memory:",
        extractor: Optional[Extractor] = None,
        functional_predicates: Optional[set] = None,
        inverse_functional_predicates: Optional[set] = None,
    ) -> None:
        self.store = GraphStore(path)
        self.extractor = extractor or RuleBasedExtractor()
        self.functional_predicates = (
            set(functional_predicates)
            if functional_predicates is not None
            else set(FUNCTIONAL_PREDICATES)
        )
        self.inverse_functional_predicates = (
            set(inverse_functional_predicates)
            if inverse_functional_predicates is not None
            else set(INVERSE_FUNCTIONAL_PREDICATES)
        )

    # ------------------------------------------------------------ ingestion

    def ingest(
        self,
        content: str,
        kind: str = "message",
        source: str = "unknown",
        occurred_at: Optional[str] = None,
    ) -> IngestReport:
        """Full read-write loop for a free-text episode."""
        episode = Episode(
            content=content, kind=kind, source=source, occurred_at=occurred_at
        )
        facts = self.extractor.extract(episode)
        return self._apply(episode, facts)

    def ingest_facts(
        self,
        facts: Iterable[Fact],
        kind: str = "agent_output",
        source: str = "structured",
        occurred_at: Optional[str] = None,
    ) -> IngestReport:
        """Ingest pre-structured facts (e.g. produced by another agent)."""
        facts = list(facts)
        content = "; ".join(
            f"{f.subject} {f.predicate} {f.object}" for f in facts
        )
        episode = Episode(
            content=content, kind=kind, source=source, occurred_at=occurred_at
        )
        return self._apply(episode, facts)

    def _apply(self, episode: Episode, facts: List[Fact]) -> IngestReport:
        self.store.add_episode(episode)
        report = IngestReport(episode_id=episode.id, facts_extracted=len(facts))
        for fact in facts:
            self._apply_fact(episode, fact, report)
        return report

    def _apply_fact(self, episode: Episode, fact: Fact, report: IngestReport) -> None:
        # Identity assertion: merge/alias the two names instead of writing an edge.
        if fact.predicate == "same_as":
            merged = self.merge_entities(fact.subject, fact.object, report)
            report.notes.append(
                f"identity: {fact.object!r} now resolves to node {merged.id}"
                f" ({merged.label})"
            )
            return

        subject = self.store.upsert_node(fact.subject, fact.subject_type)
        obj = self.store.upsert_node(fact.object, fact.object_type)
        now = utcnow()
        valid_from = fact.valid_from or episode.occurred_at or now

        # SEARCH: what does the graph currently believe about (subject, predicate)?
        current = self.store.edges(
            subject_id=subject.id, predicate=fact.predicate, current_only=True
        )

        # Negative fact ("Alice left Acme"): end the matching edge, write nothing.
        if not fact.polarity:
            ended = False
            for edge in current:
                if edge.object_id == obj.id:
                    self.store.invalidate_edge(
                        edge.id, valid_to=valid_from, invalidated_at=now
                    )
                    self.store.add_edge_provenance(edge.id, episode.id)
                    report.edges_invalidated.append(edge.id)
                    ended = True
            if not ended:
                report.notes.append(
                    f"negative fact had no matching current edge: "
                    f"{fact.subject} -{fact.predicate}- {fact.object}"
                )
            return

        # Same fact already believed -> reaffirm (provenance grows, no duplicate).
        for edge in current:
            if edge.object_id == obj.id:
                self.store.add_edge_provenance(edge.id, episode.id)
                report.edges_reaffirmed.append(edge.id)
                return

        # CONFLICT: functional predicate — subject may hold only one current
        # object; inverse-functional — object may hold only one current subject
        # (a new CEO displaces the old one even though the subjects differ).
        superseded: List[Edge] = []
        if fact.predicate in self.functional_predicates:
            superseded = [e for e in current if e.object_id != obj.id]
        if fact.predicate in self.inverse_functional_predicates:
            object_side = self.store.edges(
                predicate=fact.predicate, object_id=obj.id, current_only=True
            )
            seen_ids = {e.id for e in superseded}
            superseded += [
                e for e in object_side
                if e.subject_id != subject.id and e.id not in seen_ids
            ]

        new_edge = Edge(
            id=new_id("e"),
            subject_id=subject.id,
            predicate=fact.predicate,
            object_id=obj.id,
            valid_from=valid_from,
            valid_to=fact.valid_to,
            recorded_at=now,
            confidence=fact.confidence,
            episodes=[episode.id],
            snippet=fact.snippet,
        )

        for old in superseded:
            # Invalidate, don't delete: close valid time at the moment the new
            # fact takes over, stamp record time, link the supersession chain.
            self.store.invalidate_edge(
                old.id,
                valid_to=valid_from,
                superseded_by=new_edge.id,
                invalidated_at=now,
            )
            report.edges_invalidated.append(old.id)

        self.store.add_edge(new_edge)
        report.edges_written.append(new_edge.id)

    # ----------------------------------------------------- entity resolution

    def merge_entities(
        self, keep_label: str, absorb_label: str,
        report: Optional[IngestReport] = None,
    ) -> Node:
        """Declare two names to be the same entity.

        If only one (or neither) has a node, the other name becomes an alias.
        If both have nodes, the absorbed node's edges are repointed onto the
        kept node and duplicate/conflicting current facts are reconciled —
        edge history and provenance survive intact.
        """
        keep = self.store.find_node(keep_label)
        absorb = self.store.find_node(absorb_label)
        if keep is None and absorb is None:
            keep = self.store.upsert_node(keep_label)
            self.store.add_alias(keep.id, absorb_label)
            return keep
        if keep is None:
            self.store.add_alias(absorb.id, keep_label)
            return absorb
        if absorb is None or keep.id == absorb.id:
            if absorb is None:
                self.store.add_alias(keep.id, absorb_label)
            return keep
        merged = self.store.merge_nodes(keep.id, absorb.id)
        self._reconcile_after_merge(merged.id, report)
        return merged

    def _reconcile_after_merge(
        self, node_id: str, report: Optional[IngestReport] = None
    ) -> None:
        """After a merge the node can carry duplicate or conflicting current
        edges (each half asserted its own facts). Exact duplicates collapse
        into the oldest edge (provenance merged); functional conflicts resolve
        in favor of the most recently learned fact — invalidated, never deleted."""
        now = utcnow()
        for pick_object_side in (False, True):
            groups: Dict[tuple, List[Edge]] = {}
            edges = self.store.edges(
                **{"object_id" if pick_object_side else "subject_id": node_id},
                current_only=True,
            )
            for e in edges:
                groups.setdefault((e.subject_id, e.predicate, e.object_id), []).append(e)
            # 1) collapse exact duplicate triples
            for triple, dupes in groups.items():
                if len(dupes) < 2:
                    continue
                dupes.sort(key=lambda e: e.recorded_at)
                keeper = dupes[0]
                for dupe in dupes[1:]:
                    for ep in dupe.episodes:
                        self.store.add_edge_provenance(keeper.id, ep)
                    self.store.invalidate_edge(
                        dupe.id, superseded_by=keeper.id, invalidated_at=now
                    )
                    if report:
                        report.edges_invalidated.append(dupe.id)
            # 2) resolve functional conflicts: newest information wins
            byhead: Dict[tuple, List[Edge]] = {}
            for e in self.store.edges(
                **{"object_id" if pick_object_side else "subject_id": node_id},
                current_only=True,
            ):
                functional = (
                    e.predicate in self.inverse_functional_predicates
                    if pick_object_side
                    else e.predicate in self.functional_predicates
                )
                if functional:
                    byhead.setdefault((e.predicate,), []).append(e)
            for _, rivals in byhead.items():
                if len(rivals) < 2:
                    continue
                rivals.sort(key=lambda e: e.recorded_at)
                winner = rivals[-1]
                for loser in rivals[:-1]:
                    self.store.invalidate_edge(
                        loser.id, superseded_by=winner.id, invalidated_at=now
                    )
                    if report:
                        report.edges_invalidated.append(loser.id)

    # -------------------------------------------------------- link analysis

    def path(
        self, from_label: str, to_label: str,
        current_only: bool = True, max_depth: int = 6,
    ) -> List[Dict]:
        """Maltego-style link analysis: shortest chain of facts connecting two
        entities (BFS, edges traversable in either direction). Each hop is
        returned with the edge and the node it reaches."""
        start = self.store.find_node(from_label)
        goal = self.store.find_node(to_label)
        if start is None or goal is None:
            return []
        frontier = [start.id]
        came_from: Dict[str, tuple] = {start.id: None}  # node_id -> (prev_id, edge)
        depth = 0
        while frontier and depth < max_depth:
            next_frontier = []
            for node_id in frontier:
                for edge, other in self.store.neighbors(node_id, current_only):
                    if other.id in came_from:
                        continue
                    came_from[other.id] = (node_id, edge)
                    if other.id == goal.id:
                        return self._unwind_path(goal.id, came_from)
                    next_frontier.append(other.id)
            frontier = next_frontier
            depth += 1
        return []

    def _unwind_path(self, goal_id: str, came_from: Dict[str, tuple]) -> List[Dict]:
        hops: List[Dict] = []
        node_id = goal_id
        while came_from[node_id] is not None:
            prev_id, edge = came_from[node_id]
            hops.append({
                "edge": edge,
                "from": self.store.get_node(prev_id),
                "to": self.store.get_node(node_id),
                "forward": edge.subject_id == prev_id,
            })
            node_id = prev_id
        hops.reverse()
        return hops

    # ---------------------------------------------------------------- diffs

    def changes(self, since: str, until: Optional[str] = None) -> Dict[str, List[Edge]]:
        """What the graph learned / stopped believing in a record-time window."""
        return self.store.changes(since, until)

    # -------------------------------------------------------------- queries

    def now(self) -> List[Edge]:
        """Everything believed true right now."""
        return self.store.edges(current_only=True)

    def at(self, valid_time: str) -> List[Edge]:
        """What was true in the world at `valid_time` (per current knowledge)."""
        return self.store.edges_valid_at(valid_time)

    def as_known_at(self, record_time: str) -> List[Edge]:
        """What the system believed at `record_time` (audit time travel)."""
        return self.store.edges_known_at(record_time)

    def bitemporal(self, valid_time: str, record_time: str) -> List[Edge]:
        return self.store.edges_bitemporal(valid_time, record_time)

    def history(self, subject: str, predicate: Optional[str] = None) -> List[Edge]:
        node = self.store.find_node(subject)
        if node is None:
            return []
        return self.store.history(node.id, predicate)

    def neighbors(self, label: str, current_only: bool = True):
        node = self.store.find_node(label)
        if node is None:
            return []
        return self.store.neighbors(node.id, current_only=current_only)

    # ---------------------------------------------------------- explanation

    def explain(self, edge_id: str) -> Dict:
        """Ground an edge: its full temporal story plus source episodes."""
        edge = self.store.get_edge(edge_id)
        if edge is None:
            return {"error": f"no edge {edge_id}"}
        subject = self.store.get_node(edge.subject_id)
        obj = self.store.get_node(edge.object_id)
        episodes = [
            ep.to_dict()
            for ep in (self.store.get_episode(eid) for eid in edge.episodes)
            if ep
        ]
        successor = (
            self.store.get_edge(edge.superseded_by) if edge.superseded_by else None
        )
        status = "current" if edge.is_current else "expired"
        story = {
            "fact": f"{subject.label} —{edge.predicate}→ {obj.label}",
            "status": status,
            "valid_time": {"from": edge.valid_from, "to": edge.valid_to},
            "record_time": {
                "learned_at": edge.recorded_at,
                "invalidated_at": edge.invalidated_at,
            },
            "confidence": edge.confidence,
            "grounding": {
                "snippet": edge.snippet,
                "episodes": episodes,
            },
        }
        if successor:
            succ_obj = self.store.get_node(successor.object_id)
            story["superseded_by"] = {
                "edge_id": successor.id,
                "fact": f"{subject.label} —{successor.predicate}→ {succ_obj.label}",
                "recorded_at": successor.recorded_at,
            }
        return story

    def render_edge(self, edge: Edge) -> str:
        s = self.store.get_node(edge.subject_id)
        o = self.store.get_node(edge.object_id)
        flag = "" if edge.is_current else "  [expired]"
        return f"{s.label} —{edge.predicate}→ {o.label}{flag}"

    def close(self) -> None:
        self.store.close()
