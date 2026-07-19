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
