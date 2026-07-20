"""SQLite-backed bitemporal graph store.

Append-only by design: edges are inserted and later *closed* (valid_to,
invalidated_at, superseded_by), never updated in place beyond closing, and
never deleted. Every query that involves time takes the two clocks seriously:

* valid time   filters on valid_from / valid_to      ("true in the world at t")
* record time  filters on recorded_at / invalidated_at ("known to the system at t")
"""

from __future__ import annotations

import json
import sqlite3
from typing import Dict, Iterable, List, Optional, Tuple

from .models import Edge, Episode, Node, new_id, normalize_key, utcnow

_SCHEMA = """
CREATE TABLE IF NOT EXISTS episodes (
    id          TEXT PRIMARY KEY,
    kind        TEXT NOT NULL,
    source      TEXT NOT NULL,
    content     TEXT NOT NULL,
    occurred_at TEXT,
    recorded_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nodes (
    id         TEXT PRIMARY KEY,
    key        TEXT NOT NULL UNIQUE,
    label      TEXT NOT NULL,
    type       TEXT NOT NULL DEFAULT 'entity',
    created_at TEXT NOT NULL,
    attrs      TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS edges (
    id             TEXT PRIMARY KEY,
    subject_id     TEXT NOT NULL REFERENCES nodes(id),
    predicate      TEXT NOT NULL,
    object_id      TEXT NOT NULL REFERENCES nodes(id),
    valid_from     TEXT NOT NULL,
    valid_to       TEXT,
    recorded_at    TEXT NOT NULL,
    invalidated_at TEXT,
    superseded_by  TEXT,
    confidence     REAL NOT NULL DEFAULT 0.9,
    episodes       TEXT NOT NULL DEFAULT '[]',
    snippet        TEXT NOT NULL DEFAULT '',
    attrs          TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS aliases (
    alias_key  TEXT PRIMARY KEY,
    node_id    TEXT NOT NULL REFERENCES nodes(id),
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_edges_subject   ON edges(subject_id, predicate);
CREATE INDEX IF NOT EXISTS idx_edges_object    ON edges(object_id);
CREATE INDEX IF NOT EXISTS idx_edges_predicate ON edges(predicate);
"""


def _row_to_node(row: sqlite3.Row) -> Node:
    return Node(
        id=row["id"],
        key=row["key"],
        label=row["label"],
        type=row["type"],
        created_at=row["created_at"],
        attrs=json.loads(row["attrs"]),
    )


def _row_to_edge(row: sqlite3.Row) -> Edge:
    return Edge(
        id=row["id"],
        subject_id=row["subject_id"],
        predicate=row["predicate"],
        object_id=row["object_id"],
        valid_from=row["valid_from"],
        valid_to=row["valid_to"],
        recorded_at=row["recorded_at"],
        invalidated_at=row["invalidated_at"],
        superseded_by=row["superseded_by"],
        confidence=row["confidence"],
        episodes=json.loads(row["episodes"]),
        snippet=row["snippet"],
        attrs=json.loads(row["attrs"]),
    )


def _row_to_episode(row: sqlite3.Row) -> Episode:
    return Episode(
        id=row["id"],
        kind=row["kind"],
        source=row["source"],
        content=row["content"],
        occurred_at=row["occurred_at"],
        recorded_at=row["recorded_at"],
    )


class GraphStore:
    def __init__(self, path: str = ":memory:") -> None:
        self.conn = sqlite3.connect(path)
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript(_SCHEMA)
        self.conn.commit()

    def close(self) -> None:
        self.conn.close()

    # ------------------------------------------------------------- episodes

    def add_episode(self, episode: Episode) -> Episode:
        self.conn.execute(
            "INSERT INTO episodes (id, kind, source, content, occurred_at, recorded_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (
                episode.id,
                episode.kind,
                episode.source,
                episode.content,
                episode.occurred_at,
                episode.recorded_at,
            ),
        )
        self.conn.commit()
        return episode

    def get_episode(self, episode_id: str) -> Optional[Episode]:
        row = self.conn.execute(
            "SELECT * FROM episodes WHERE id = ?", (episode_id,)
        ).fetchone()
        return _row_to_episode(row) if row else None

    def episodes(self) -> List[Episode]:
        rows = self.conn.execute(
            "SELECT * FROM episodes ORDER BY recorded_at"
        ).fetchall()
        return [_row_to_episode(r) for r in rows]

    # ---------------------------------------------------------------- nodes

    def upsert_node(self, label: str, type: str = "entity") -> Node:
        key = normalize_key(label)
        # Alias resolution first: "Big Blue" may already point at IBM's node.
        aliased = self._resolve_alias(key)
        if aliased is not None:
            return aliased
        row = self.conn.execute(
            "SELECT * FROM nodes WHERE key = ?", (key,)
        ).fetchone()
        if row:
            node = _row_to_node(row)
            # A more specific type refines a generic one, never the reverse.
            if node.type == "entity" and type != "entity":
                self.conn.execute(
                    "UPDATE nodes SET type = ? WHERE id = ?", (type, node.id)
                )
                self.conn.commit()
                node.type = type
            return node
        node = Node(id=new_id("n"), key=key, label=label.strip(), type=type)
        self.conn.execute(
            "INSERT INTO nodes (id, key, label, type, created_at, attrs)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (node.id, node.key, node.label, node.type, node.created_at,
             json.dumps(node.attrs)),
        )
        self.conn.commit()
        return node

    def get_node(self, node_id: str) -> Optional[Node]:
        row = self.conn.execute(
            "SELECT * FROM nodes WHERE id = ?", (node_id,)
        ).fetchone()
        return _row_to_node(row) if row else None

    def find_node(self, label: str) -> Optional[Node]:
        key = normalize_key(label)
        aliased = self._resolve_alias(key)
        if aliased is not None:
            return aliased
        row = self.conn.execute(
            "SELECT * FROM nodes WHERE key = ?", (key,)
        ).fetchone()
        return _row_to_node(row) if row else None

    # -------------------------------------------------------------- aliases

    def _resolve_alias(self, key: str) -> Optional[Node]:
        row = self.conn.execute(
            "SELECT node_id FROM aliases WHERE alias_key = ?", (key,)
        ).fetchone()
        return self.get_node(row["node_id"]) if row else None

    def add_alias(self, node_id: str, alias: str) -> None:
        self.conn.execute(
            "INSERT OR REPLACE INTO aliases (alias_key, node_id, created_at)"
            " VALUES (?, ?, ?)",
            (normalize_key(alias), node_id, utcnow()),
        )
        self.conn.commit()

    def aliases_of(self, node_id: str) -> List[str]:
        rows = self.conn.execute(
            "SELECT alias_key FROM aliases WHERE node_id = ? ORDER BY alias_key",
            (node_id,),
        ).fetchall()
        return [r["alias_key"] for r in rows]

    def merge_nodes(self, keep_id: str, absorb_id: str) -> Optional[Node]:
        """Merge `absorb` into `keep`: repoint every edge, register the old
        label as an alias, and remove the absorbed node record. Edge history
        (timestamps, invalidations, provenance) is untouched."""
        keep = self.get_node(keep_id)
        absorb = self.get_node(absorb_id)
        if keep is None or absorb is None or keep_id == absorb_id:
            return keep
        self.conn.execute(
            "UPDATE edges SET subject_id = ? WHERE subject_id = ?",
            (keep_id, absorb_id),
        )
        self.conn.execute(
            "UPDATE edges SET object_id = ? WHERE object_id = ?",
            (keep_id, absorb_id),
        )
        self.conn.execute(
            "UPDATE aliases SET node_id = ? WHERE node_id = ?",
            (keep_id, absorb_id),
        )
        self.conn.execute("DELETE FROM nodes WHERE id = ?", (absorb_id,))
        self.conn.commit()
        self.add_alias(keep_id, absorb.label)
        return self.get_node(keep_id)

    def nodes(self) -> List[Node]:
        rows = self.conn.execute("SELECT * FROM nodes ORDER BY label").fetchall()
        return [_row_to_node(r) for r in rows]

    # ---------------------------------------------------------------- edges

    def add_edge(self, edge: Edge) -> Edge:
        self.conn.execute(
            "INSERT INTO edges (id, subject_id, predicate, object_id, valid_from,"
            " valid_to, recorded_at, invalidated_at, superseded_by, confidence,"
            " episodes, snippet, attrs)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                edge.id, edge.subject_id, edge.predicate, edge.object_id,
                edge.valid_from, edge.valid_to, edge.recorded_at,
                edge.invalidated_at, edge.superseded_by, edge.confidence,
                json.dumps(edge.episodes), edge.snippet, json.dumps(edge.attrs),
            ),
        )
        self.conn.commit()
        return edge

    def get_edge(self, edge_id: str) -> Optional[Edge]:
        row = self.conn.execute(
            "SELECT * FROM edges WHERE id = ?", (edge_id,)
        ).fetchone()
        return _row_to_edge(row) if row else None

    def invalidate_edge(
        self,
        edge_id: str,
        valid_to: Optional[str] = None,
        superseded_by: Optional[str] = None,
        invalidated_at: Optional[str] = None,
    ) -> Optional[Edge]:
        """Expire an edge — the audit trail keeps it forever."""
        edge = self.get_edge(edge_id)
        if edge is None:
            return None
        invalidated_at = invalidated_at or utcnow()
        attrs = dict(edge.attrs)
        if edge.valid_to is None:
            # Remember that this valid_to was set by invalidation, not asserted
            # in the original fact — record-time travel uses this to know the
            # edge was open-ended when the system still believed it.
            attrs["valid_to_from_invalidation"] = True
        valid_to = edge.valid_to or valid_to or invalidated_at
        self.conn.execute(
            "UPDATE edges SET invalidated_at = ?, valid_to = ?, superseded_by = ?,"
            " attrs = ? WHERE id = ?",
            (invalidated_at, valid_to, superseded_by, json.dumps(attrs), edge_id),
        )
        self.conn.commit()
        return self.get_edge(edge_id)

    def add_edge_provenance(self, edge_id: str, episode_id: str) -> None:
        edge = self.get_edge(edge_id)
        if edge is None or episode_id in edge.episodes:
            return
        edge.episodes.append(episode_id)
        self.conn.execute(
            "UPDATE edges SET episodes = ? WHERE id = ?",
            (json.dumps(edge.episodes), edge_id),
        )
        self.conn.commit()

    # ------------------------------------------------------------- querying

    def edges(
        self,
        subject_id: Optional[str] = None,
        predicate: Optional[str] = None,
        object_id: Optional[str] = None,
        current_only: bool = False,
    ) -> List[Edge]:
        sql = "SELECT * FROM edges WHERE 1=1"
        params: list = []
        if subject_id:
            sql += " AND subject_id = ?"
            params.append(subject_id)
        if predicate:
            sql += " AND predicate = ?"
            params.append(predicate)
        if object_id:
            sql += " AND object_id = ?"
            params.append(object_id)
        if current_only:
            sql += " AND invalidated_at IS NULL AND valid_to IS NULL"
        sql += " ORDER BY recorded_at"
        rows = self.conn.execute(sql, params).fetchall()
        return [_row_to_edge(r) for r in rows]

    def edges_valid_at(self, valid_time: str) -> List[Edge]:
        """Facts that were true in the world at `valid_time`, per current belief.

        Uses the *latest* record state: a superseded edge whose valid interval
        covers `valid_time` still counts — it used to be true, and the system
        still believes it was. A fact retracted as never-true is represented by
        an empty valid interval (valid_to == valid_from), which this query
        naturally excludes.
        """
        rows = self.conn.execute(
            "SELECT * FROM edges"
            " WHERE valid_from <= ? AND (valid_to IS NULL OR valid_to > ?)"
            " ORDER BY recorded_at",
            (valid_time, valid_time),
        ).fetchall()
        return [_row_to_edge(r) for r in rows]

    def edges_known_at(self, record_time: str) -> List[Edge]:
        """Facts the *system believed* at `record_time` (time-travel the database)."""
        rows = self.conn.execute(
            "SELECT * FROM edges WHERE recorded_at <= ?"
            " AND (invalidated_at IS NULL OR invalidated_at > ?)"
            " ORDER BY recorded_at",
            (record_time, record_time),
        ).fetchall()
        return [_row_to_edge(r) for r in rows]

    def edges_bitemporal(self, valid_time: str, record_time: str) -> List[Edge]:
        """What did the system, at `record_time`, believe was true at `valid_time`?

        If an edge's valid_to was only set later by invalidation (marked in
        attrs), the edge was still open-ended as of `record_time`, so it is
        treated as such here.
        """
        rows = self.conn.execute(
            "SELECT * FROM edges WHERE recorded_at <= ?"
            " AND (invalidated_at IS NULL OR invalidated_at > ?)"
            " AND valid_from <= ?"
            " AND (valid_to IS NULL OR valid_to > ?"
            "      OR (json_extract(attrs, '$.valid_to_from_invalidation') = 1"
            "          AND (invalidated_at IS NULL OR invalidated_at > ?)))"
            " ORDER BY recorded_at",
            (record_time, record_time, valid_time, valid_time, record_time),
        ).fetchall()
        return [_row_to_edge(r) for r in rows]

    def history(self, subject_id: str, predicate: Optional[str] = None) -> List[Edge]:
        """Every version of the facts about a subject, current and expired."""
        return self.edges(subject_id=subject_id, predicate=predicate)

    def neighbors(self, node_id: str, current_only: bool = True) -> List[Tuple[Edge, Node]]:
        out: List[Tuple[Edge, Node]] = []
        for edge in self.edges(subject_id=node_id, current_only=current_only):
            other = self.get_node(edge.object_id)
            if other:
                out.append((edge, other))
        for edge in self.edges(object_id=node_id, current_only=current_only):
            other = self.get_node(edge.subject_id)
            if other:
                out.append((edge, other))
        return out

    def changes(self, since: str, until: Optional[str] = None) -> Dict[str, List[Edge]]:
        """Audit diff over record time: what the system learned and what it
        stopped believing in the window [since, until]."""
        until = until or utcnow()
        learned = self.conn.execute(
            "SELECT * FROM edges WHERE recorded_at > ? AND recorded_at <= ?"
            " ORDER BY recorded_at",
            (since, until),
        ).fetchall()
        invalidated = self.conn.execute(
            "SELECT * FROM edges WHERE invalidated_at IS NOT NULL"
            " AND invalidated_at > ? AND invalidated_at <= ?"
            " ORDER BY invalidated_at",
            (since, until),
        ).fetchall()
        return {
            "learned": [_row_to_edge(r) for r in learned],
            "invalidated": [_row_to_edge(r) for r in invalidated],
        }

    def stats(self) -> Dict[str, int]:
        q = lambda sql: self.conn.execute(sql).fetchone()[0]  # noqa: E731
        return {
            "episodes": q("SELECT COUNT(*) FROM episodes"),
            "nodes": q("SELECT COUNT(*) FROM nodes"),
            "edges_total": q("SELECT COUNT(*) FROM edges"),
            "edges_current": q(
                "SELECT COUNT(*) FROM edges"
                " WHERE invalidated_at IS NULL AND valid_to IS NULL"
            ),
            "edges_expired": q(
                "SELECT COUNT(*) FROM edges WHERE invalidated_at IS NOT NULL"
            ),
        }
