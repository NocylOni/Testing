"""Data model: episodes, candidate facts, nodes and bitemporal edges."""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional


def utcnow() -> str:
    """Current UTC time as an ISO-8601 string (second precision)."""
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


def normalize_key(name: str) -> str:
    """Canonical identity key for an entity name."""
    return " ".join(name.strip().lower().split())


def normalize_predicate(predicate: str) -> str:
    return "_".join(predicate.strip().lower().split())


@dataclass
class Episode:
    """A unit of incoming information: a message, document, or agent output."""

    content: str
    kind: str = "message"          # message | document | agent_output
    source: str = "unknown"        # who/what produced it
    occurred_at: Optional[str] = None  # valid-time hint for facts inside it
    id: str = field(default_factory=lambda: new_id("ep"))
    recorded_at: str = field(default_factory=utcnow)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "source": self.source,
            "content": self.content,
            "occurred_at": self.occurred_at,
            "recorded_at": self.recorded_at,
        }


@dataclass
class Fact:
    """A candidate fact extracted from an episode, before it hits the graph."""

    subject: str
    predicate: str
    object: str
    subject_type: str = "entity"
    object_type: str = "entity"
    valid_from: Optional[str] = None   # when the fact became true in the world
    valid_to: Optional[str] = None     # when it stopped being true, if known
    polarity: bool = True              # False = assertion that fact ENDED
    confidence: float = 0.9
    snippet: str = ""                  # the source text this was parsed from

    def __post_init__(self) -> None:
        self.predicate = normalize_predicate(self.predicate)


@dataclass
class Node:
    """An entity in the graph (person, org, place, ...)."""

    id: str
    key: str
    label: str
    type: str = "entity"
    created_at: str = field(default_factory=utcnow)
    attrs: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "key": self.key,
            "label": self.label,
            "type": self.type,
            "created_at": self.created_at,
            "attrs": self.attrs,
        }


@dataclass
class Edge:
    """A bitemporal edge: one fact, with both clocks attached.

    Valid time  — when the fact was true in the world:
        valid_from .. valid_to        (valid_to None => still true)
    Record time — when the system knew about it:
        recorded_at .. invalidated_at (invalidated_at None => still believed)

    An edge is never deleted. When it is contradicted, invalidated_at is set,
    valid_to is closed, and superseded_by points at the replacing edge.
    """

    id: str
    subject_id: str
    predicate: str
    object_id: str
    valid_from: str
    recorded_at: str
    valid_to: Optional[str] = None
    invalidated_at: Optional[str] = None
    superseded_by: Optional[str] = None
    confidence: float = 0.9
    episodes: List[str] = field(default_factory=list)  # provenance episode ids
    snippet: str = ""
    attrs: Dict[str, Any] = field(default_factory=dict)

    @property
    def is_current(self) -> bool:
        """Believed by the system and still true in the world."""
        return self.invalidated_at is None and self.valid_to is None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "subject_id": self.subject_id,
            "predicate": self.predicate,
            "object_id": self.object_id,
            "valid_from": self.valid_from,
            "valid_to": self.valid_to,
            "recorded_at": self.recorded_at,
            "invalidated_at": self.invalidated_at,
            "superseded_by": self.superseded_by,
            "confidence": self.confidence,
            "episodes": self.episodes,
            "snippet": self.snippet,
            "attrs": self.attrs,
        }


@dataclass
class IngestReport:
    """What one ingest cycle did to the graph — the explainable receipt."""

    episode_id: str
    facts_extracted: int = 0
    edges_written: List[str] = field(default_factory=list)
    edges_invalidated: List[str] = field(default_factory=list)
    edges_reaffirmed: List[str] = field(default_factory=list)
    notes: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "episode_id": self.episode_id,
            "facts_extracted": self.facts_extracted,
            "edges_written": self.edges_written,
            "edges_invalidated": self.edges_invalidated,
            "edges_reaffirmed": self.edges_reaffirmed,
            "notes": self.notes,
        }
