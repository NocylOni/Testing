"""living_graph — a dynamic, living knowledge graph.

A bitemporal knowledge graph that updates itself continuously as new
information ("episodes") arrives, instead of being rebuilt from scratch.

Core ideas
----------
* Read-write loop: episode arrives -> extract candidate facts -> search the
  existing graph -> detect conflicts -> invalidate superseded edges (never
  delete) -> write new edges.
* Two clocks, not one:
    - valid time  : when the fact was true in the world (valid_from/valid_to)
    - record time : when the system learned it (recorded_at/invalidated_at)
* Full audit trail: old facts are expired, not erased, so agents can reason
  about what is true *now* versus what *used to be* true — and about what the
  system believed at any point in the past.
"""

from .models import Episode, Fact, Node, Edge, IngestReport
from .store import GraphStore
from .extractor import RuleBasedExtractor, Extractor
from .engine import LivingGraph

__all__ = [
    "Episode",
    "Fact",
    "Node",
    "Edge",
    "IngestReport",
    "GraphStore",
    "Extractor",
    "RuleBasedExtractor",
    "LivingGraph",
]

__version__ = "0.1.0"
