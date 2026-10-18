"""Core data models: story state and search candidates."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, List, Optional, Set, Tuple

from .constraint import Constraint, PHASE_ORDER


@dataclass
class SearchStats:
    states_generated: int = 0
    states_evaluated: int = 0
    states_rejected: int = 0
    backtracks: int = 0
    valid_candidates: int = 0
    max_depth: int = 0
    elapsed_seconds: float = 0.0
    search_completed_normally: bool = True  # False if stopped by a cap

    def to_dict(self):
        return {
            "states_generated": self.states_generated,
            "states_evaluated": self.states_evaluated,
            "states_rejected": self.states_rejected,
            "backtracks": self.backtracks,
            "valid_candidates": self.valid_candidates,
            "max_depth": self.max_depth,
            "elapsed_seconds": round(self.elapsed_seconds, 4),
            "search_completed_normally": self.search_completed_normally,
        }


@dataclass
class StoryState:
    """A node in the search tree: a partial scene assignment."""

    node_id: int
    parent_id: Optional[int]
    scene: int              # the scene index this node assigns (1-based)
    value: Optional[str]    # event id assigned at this scene (None = root)
    depth: int
    assignment: Dict[int, str] = field(default_factory=dict)
    facts: Set[str] = field(default_factory=set)
    rule_firings: List[str] = field(default_factory=list)

    def clone_with(self, scene: int, value: str) -> "StoryState":
        assignment = dict(self.assignment)
        assignment[scene] = value
        return StoryState(
            node_id=-1,
            parent_id=self.node_id,
            scene=scene,
            value=value,
            depth=self.depth + 1,
            assignment=assignment,
            facts=set(self.facts),
        )


@dataclass
class Candidate:
    """A complete, valid story found by the search."""

    index: int              # discovery order (0-based)
    label: str              # A, B, C, ...
    assignment: Dict[int, str]
    backtracks_charged: int  # backtracks incurred since previous candidate
    score: float = 0.0
    breakdown: List[Dict] = field(default_factory=list)

    def scene_list(self, num_scenes: int) -> List[str]:
        return [self.assignment.get(s, "") for s in range(1, num_scenes + 1)]

    @staticmethod
    def label_for(index: int) -> str:
        # A, B, ..., Z, AA, AB ... (deterministic)
        n = index
        letters = ""
        while True:
            letters = chr(ord("A") + n % 26) + letters
            n = n // 26 - 1
            if n < 0:
                return letters
