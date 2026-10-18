"""Alternative uninformed search strategies for comparison mode (FOAI Unit II).

BFS and DFS explore the SAME story space with the SAME constraint checks,
but without the MRV/LCV heuristics or forward checking. They exist to make
one academic point measurable: informed search reaches valid candidates
with less work than uninformed search.

Both strategies are deterministic, emit the same event stream as the
backtracking search, and can be stopped by the same caps.
"""

from __future__ import annotations

import time
from collections import deque
from typing import Dict, List, Optional, Set, Tuple

from ..models.story_state import Candidate, SearchStats
from .backtracking import EventEmitter
from .csp import StoryCSP


class _BaseSearch:
    """Shared machinery for BFS/DFS: plain ordered domain values, real
    constraint checks, event emission, and stats."""

    def __init__(self, csp: StoryCSP, emitter: EventEmitter, max_nodes: int, max_candidates: int):
        self.csp = csp
        self.emit = emitter
        self.max_nodes = max_nodes
        self.max_candidates = max_candidates
        self.stats = SearchStats()
        self.nodes: Dict[int, Dict] = {}
        self.candidates: List[Candidate] = []
        self._next_id = 1

    # ------------------------------------------------------------------
    def _make_node(self, parent: Optional[int], scene: int, value: Optional[str],
                   depth: int, assignment: Dict[int, str], status: str,
                   reason: str = "", constraint_id: Optional[str] = None) -> int:
        nid = self._next_id
        self._next_id += 1
        self.nodes[nid] = {
            "id": nid, "parent": parent, "scene": scene, "value": value, "depth": depth,
            "status": status, "reason": reason, "constraint_id": constraint_id,
            "children": [], "order": nid,
        }
        if parent is not None:
            self.nodes[parent]["children"].append(nid)
        return nid

    # ------------------------------------------------------------------
    def _available_values(self, scene: int, facts: Set[str]) -> List[str]:
        vals = [
            v for v in self.csp.initial_domains.get(scene, [])
            if self.csp.rule_available(v, facts)
        ]
        return vals

    # ------------------------------------------------------------------
    def _advance_facts(self, assignment: Dict[int, str]) -> Set[str]:
        facts = {"time_started"}
        for s in sorted(assignment):
            facts.update(self.csp.events[assignment[s]].get("provides_facts", []))
        facts, _ = self.csp.rule_engine.advance(facts, list(assignment.values()), "")
        return facts

    # ------------------------------------------------------------------
    def _try_expand(self, parent_id: int, scene: int, value: str,
                    parent_assignment: Dict[int, str], depth: int) -> Optional[Tuple[int, Dict[int, str], Set[str]]]:
        """Check one child assignment. Returns (node_id, assignment, facts)
        if the child is consistent, else None (after emitting events)."""
        self.stats.states_generated += 1
        self.stats.max_depth = max(self.stats.max_depth, depth)
        assignment = {**parent_assignment, scene: value}
        nid = self._make_node(parent_id, scene, value, depth, assignment, "active")
        self.emit("STATE_CREATED", {
            "node": self.nodes[nid], "parent": parent_id,
            "assignment": assignment, "stats": self.stats.to_dict(),
        })

        if not self.csp.rule_available(value, self._facts_of(parent_assignment)):
            missing = self.csp.rule_engine.why_unavailable(self.csp.events[value], self._facts_of(parent_assignment))
            self.stats.states_evaluated += 1
            self.stats.states_rejected += 1
            self.nodes[nid]["status"] = "rejected"
            self.nodes[nid]["constraint_id"] = "RULES"
            self.nodes[nid]["reason"] = "; ".join(missing)
            self.emit("CONSTRAINT_FAILED", {
                "node": nid, "constraint_id": "RULES",
                "reason": f"Rule-based availability: missing facts {missing}",
                "stats": self.stats.to_dict(),
            })
            return None

        ok, violation = self.csp.is_consistent(assignment, final=False)
        self.stats.states_evaluated += 1
        if not ok:
            c, _, reason = violation
            self.stats.states_rejected += 1
            self.nodes[nid]["status"] = "rejected"
            self.nodes[nid]["constraint_id"] = c.id
            self.nodes[nid]["reason"] = reason
            self.emit("CONSTRAINT_FAILED", {
                "node": nid, "constraint_id": c.id, "reason": reason,
                "stats": self.stats.to_dict(),
            })
            return None

        facts = self._advance_facts(assignment)
        self.emit("CONSTRAINT_PASSED", {"node": nid, "stats": self.stats.to_dict(), "domain_removals": {}})
        return nid, assignment, facts

    # ------------------------------------------------------------------
    def _facts_of(self, assignment: Dict[int, str]) -> Set[str]:
        return self._advance_facts(assignment)

    # ------------------------------------------------------------------
    def _record_candidate(self, nid: int, assignment: Dict[int, str], charged: int) -> None:
        ok, violation = self.csp.is_consistent(assignment, final=True)
        if not ok:
            c, _, reason = violation
            self.stats.states_rejected += 1
            self.nodes[nid]["status"] = "rejected"
            self.nodes[nid]["reason"] = reason
            self.nodes[nid]["constraint_id"] = c.id
            self.emit("CONSTRAINT_FAILED", {"node": nid, "constraint_id": c.id, "reason": reason, "stats": self.stats.to_dict()})
            return
        self.stats.valid_candidates += 1
        idx = len(self.candidates)
        cand = Candidate(index=idx, label=Candidate.label_for(idx),
                         assignment=dict(assignment), backtracks_charged=charged)
        self.candidates.append(cand)
        self.nodes[nid]["status"] = "candidate"
        self.emit("CANDIDATE_COMPLETED", {
            "candidate": {"index": cand.index, "label": cand.label, "assignment": cand.assignment,
                          "backtracks_charged": cand.backtracks_charged},
            "node": nid, "stats": self.stats.to_dict(),
        })

    # ------------------------------------------------------------------
    def finish(self, start_time: float, algorithm: str) -> List[Candidate]:
        self.stats.elapsed_seconds = time.perf_counter() - start_time
        self.emit("SEARCH_COMPLETED", {"algorithm": algorithm, "stats": self.stats.to_dict(),
                                       "num_candidates": len(self.candidates)})
        return self.candidates

    # ------------------------------------------------------------------
    def _capped(self) -> bool:
        return len(self.candidates) >= self.max_candidates or self.stats.states_generated >= self.max_nodes


class BFSSearch(_BaseSearch):
    """Breadth-First Search over the story state space (queue of partials)."""

    def run(self) -> List[Candidate]:
        start = time.perf_counter()
        self.emit("SEARCH_STARTED", {"algorithm": "breadth-first search", "num_scenes": self.csp.num_scenes})
        root_assign: Dict[int, str] = {}
        self.nodes[0] = {"id": 0, "parent": None, "scene": 0, "value": None, "depth": 0,
                         "status": "root", "reason": "", "constraint_id": None, "children": [], "order": 0}
        queue: deque = deque([(0, root_assign, 0)])
        while queue:
            if self._capped():
                self.stats.search_completed_normally = False
                break
            parent_id, assignment, depth = queue.popleft()
            if len(assignment) == self.csp.num_scenes:
                continue
            facts = self._advance_facts(assignment)
            scene = min(s for s in range(1, self.csp.num_scenes + 1) if s not in assignment)
            for value in self._available_values(scene, facts):
                if self._capped():
                    self.stats.search_completed_normally = False
                    break
                res = self._try_expand(parent_id, scene, value, assignment, depth + 1)
                if res is None:
                    continue
                nid, child_assign, child_facts = res
                if len(child_assign) == self.csp.num_scenes:
                    self._record_candidate(nid, child_assign, self.stats.backtracks)
                else:
                    queue.append((nid, child_assign, depth + 1))
        return self.finish(start, "breadth-first search")


class DFSSearch(_BaseSearch):
    """Depth-First Search over the story state space (stack of partials)."""

    def run(self) -> List[Candidate]:
        start = time.perf_counter()
        self.emit("SEARCH_STARTED", {"algorithm": "depth-first search", "num_scenes": self.csp.num_scenes})
        root_assign: Dict[int, str] = {}
        self.nodes[0] = {"id": 0, "parent": None, "scene": 0, "value": None, "depth": 0,
                         "status": "root", "reason": "", "constraint_id": None, "children": [], "order": 0}
        stack: List[Tuple[int, Dict[int, str], int]] = [(0, root_assign, 0)]
        while stack:
            if self._capped():
                self.stats.search_completed_normally = False
                break
            parent_id, assignment, depth = stack.pop()
            if len(assignment) == self.csp.num_scenes:
                continue
            facts = self._advance_facts(assignment)
            scene = min(s for s in range(1, self.csp.num_scenes + 1) if s not in assignment)
            # push in reverse so lexicographically smallest event expands first
            for value in reversed(self._available_values(scene, facts)):
                if self._capped():
                    self.stats.search_completed_normally = False
                    break
                res = self._try_expand(parent_id, scene, value, assignment, depth + 1)
                if res is None:
                    continue
                nid, child_assign, child_facts = res
                if len(child_assign) == self.csp.num_scenes:
                    self._record_candidate(nid, child_assign, self.stats.backtracks)
                else:
                    stack.append((nid, child_assign, depth + 1))
        return self.finish(start, "depth-first search")
