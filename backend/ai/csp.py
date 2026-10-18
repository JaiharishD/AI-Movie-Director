"""Constraint Satisfaction Problem over scene slots (FOAI Unit III).

Variables : scene_1 .. scene_N (N = 10)
Domains   : story events whose position window covers the scene index
Constraints: the generated constraint set (structural + rulebook + user +
              genre + ending), plus dynamic rule-based availability.

The CSP supports:
- initial domain computation
- forward checking after each assignment (constraint propagation)
- detection of empty domains (dead state -> backtrack)
"""

from __future__ import annotations

from typing import Dict, List, Optional, Set, Tuple

from ..models.constraint import Constraint
from .rule_engine import RuleEngine


class StoryCSP:
    def __init__(
        self,
        constraints: List[Constraint],
        events: Dict[str, Dict],
        event_order: List[str],
        num_scenes: int,
        rule_engine: RuleEngine,
    ):
        self.constraints = constraints
        self.events = events
        self.event_order = event_order
        self.num_scenes = num_scenes
        self.rule_engine = rule_engine
        self.initial_domains = self._initial_domains()

    # ------------------------------------------------------------------
    def _initial_domains(self) -> Dict[int, List[str]]:
        """Scene i can host any event whose position window covers i.

        Scene slots are the variables; this is the initial domain before
        any propagation. Deterministic order = knowledge-base event order.
        """
        domains: Dict[int, List[str]] = {}
        for scene in range(1, self.num_scenes + 1):
            domains[scene] = [
                ev_id
                for ev_id in self.event_order
                if self.events[ev_id]["min_scene"] <= scene <= self.events[ev_id]["max_scene"]
            ]
        return domains

    # ------------------------------------------------------------------
    def check_constraints(
        self, assignment: Dict[int, str], final: bool = False
    ) -> List[Tuple[Constraint, str, str]]:
        """Evaluate every constraint against the assignment.

        Returns a list of (constraint, status, reason). Status is
        "pass" | "pending" | "fail". A partial state is valid iff no
        constraint fails.
        """
        results = []
        for c in self.constraints:
            status, reason = c.check(assignment, self.events, self.num_scenes, final=final)
            results.append((c, status, reason))
        return results

    # ------------------------------------------------------------------
    def is_consistent(self, assignment: Dict[int, str], final: bool = False) -> Tuple[bool, Optional[Tuple[Constraint, str, str]]]:
        """Fast short-circuiting check: True iff no constraint fails."""
        for c in self.constraints:
            status, reason = c.check(assignment, self.events, self.num_scenes, final=final)
            if status == "fail":
                return False, (c, status, reason)
        return True, None

    # ------------------------------------------------------------------
    def pair_ok(self, assignment: Dict[int, str], scene: int, value: str, other_scene: int, other_value: str) -> bool:
        """Cheap pairwise feasibility test used by the LCV heuristic:
        checks only constraints whose violation is detectable from a
        partial assignment (skips completion-only count constraints)."""
        merged = dict(assignment)
        merged[scene] = value
        merged[other_scene] = other_value
        for c in self.constraints:
            if not c.pairwise_relevant:
                continue
            status, _ = c.check(merged, self.events, self.num_scenes, final=False)
            if status == "fail":
                return False
        return True

    # ------------------------------------------------------------------
    def rule_available(self, ev_id: str, facts: Set[str]) -> bool:
        return self.rule_engine.event_available(self.events[ev_id], facts)

    # ------------------------------------------------------------------
    def forward_check(
        self,
        domains: Dict[int, List[str]],
        assignment: Dict[int, str],
        facts: Set[str],
        scene: int,
        value: str,
    ) -> Tuple[Dict[int, List[str]], Dict[int, List[str]], bool]:
        """Constraint propagation after placing `value` at `scene`.

        Removes from every unassigned domain every value that would
        immediately violate a constraint or is not rule-available.
        Returns (new_domains, removals, any_domain_empty).
        """
        new_assignment = dict(assignment)
        new_assignment[scene] = value
        new_domains: Dict[int, List[str]] = {}
        removals: Dict[int, List[str]] = {}

        for s in range(1, self.num_scenes + 1):
            if s in new_assignment or s == scene:
                continue
            kept: List[str] = []
            removed: List[str] = []
            for v in domains.get(s, []):
                # NOTE: do NOT remove rule-blocked values for the FUTURE here:
                # facts grow monotonically as more events are placed, so an
                # event whose prerequisites are not yet met may still become
                # placeable later. Only genuine constraint violations are
                # pruned; rule availability is re-checked at placement time.
                ok, _ = self.is_consistent({**new_assignment, s: v}, final=False)
                if not ok:
                    removed.append(v)
                else:
                    kept.append(v)
            new_domains[s] = kept
            if removed:
                removals[s] = removed

        empty = any(not vals for s, vals in new_domains.items() if s not in new_assignment)
        return new_domains, removals, empty

    # ------------------------------------------------------------------
    def domain_dicts(self, domains: Dict[int, List[str]]) -> Dict[int, Dict]:
        out = {}
        for scene, values in domains.items():
            out[scene] = [
                {
                    "id": v,
                    "label": self.events[v]["label"],
                    "available": self.rule_available(v, set()),
                }
                for v in values
            ]
        return out
