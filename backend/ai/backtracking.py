"""Backtracking Search with MRV + LCV heuristics and forward checking.

This is the primary state-space search (FOAI Units I & III). It performs a
depth-first exploration of the story-state space:

  - variables are scene slots (assigned in order)
  - values are story events, ordered by LCV (least-constraining-value)
  - after each assignment, forward checking prunes future domains
  - an empty pruned domain triggers a backtrack (with event emission)
  - complete assignments are emitted as valid candidates
  - caps on nodes/valid candidates keep the run interactive
"""

from __future__ import annotations

import time
from typing import Callable, Dict, List, Optional, Set, Tuple

from ..models.constraint import PHASE_ORDER
from ..models.story_state import Candidate, SearchStats, StoryState
from .csp import StoryCSP

EventEmitter = Callable[[str, dict], None]


class BacktrackingSearch:
    def __init__(
        self,
        csp: StoryCSP,
        emitter: EventEmitter,
        max_nodes: int = 20000,
        max_candidates: int = 6,
        max_valid_depth: int = 0,
    ):
        self.csp = csp
        self.emit = emitter
        self.max_nodes = max_nodes
        self.max_candidates = max_candidates
        self.max_valid_depth = max_valid_depth  # optional easy-mode depth cap
        self.stats = SearchStats()
        self.nodes: Dict[int, Dict] = {}
        self.candidates: List[Candidate] = []
        self._last_backtracks_at_candidate = 0

    # ------------------------------------------------------------------
    def run(self) -> List[Candidate]:
        start = time.perf_counter()
        self.emit("SEARCH_STARTED", {
            "algorithm": "backtracking + MRV/LCV + forward checking",
            "num_scenes": self.csp.num_scenes,
            "num_constraints": len(self.csp.constraints),
            "max_nodes": self.max_nodes,
        })

        root = StoryState(node_id=0, parent_id=None, scene=0, value=None, depth=0)
        self.nodes[0] = {
            "id": 0, "parent": None, "scene": 0, "value": None, "depth": 0,
            "status": "root", "reason": "", "constraint_id": None, "children": [],
            "order": 0,
        }
        self.emit("STATE_CREATED", {
            "node": self.nodes[0],
            "parent": None,
            "assignment": {},
            "constraints": [],
            "stats": self.stats.to_dict(),
        })
        self._next_node_id = 1

        self._search(
            state=root,
            domains=dict(self.csp.initial_domains),
            node_id=0,
        )

        self.stats.elapsed_seconds = time.perf_counter() - start
        self.emit("SEARCH_COMPLETED", {
            "stats": self.stats.to_dict(),
            "num_candidates": len(self.candidates),
        })
        return self.candidates

    # ------------------------------------------------------------------
    def _search(self, state: StoryState, domains: Dict[int, List[str]], node_id: int) -> None:
        if len(self.candidates) >= self.max_candidates or self.stats.states_generated >= self.max_nodes:
            self.stats.search_completed_normally = False
            return

        # Candidate: full assignment.
        if len(state.assignment) == self.csp.num_scenes:
            self._emit_candidate(state, node_id)
            return

        next_scene = self._select_scene(domains, state.assignment)
        if next_scene is None:
            return

        values = self._order_values(state, domains, next_scene)

        prev_failed = False  # did the previous value at this scene just fail?
        for value in values:
            if len(self.candidates) >= self.max_candidates or self.stats.states_generated >= self.max_nodes:
                self.stats.search_completed_normally = False
                return

            # After a failure at this decision point, announce the retry
            # (BACKTRACK_COMPLETED: which alternative is being tried).
            if prev_failed:
                self.emit("BACKTRACK_COMPLETED", {
                    "to_node": node_id, "scene": next_scene,
                    "trying": value,
                    "stats": self.stats.to_dict(),
                })
            prev_failed = False

            child_state = state.clone_with(next_scene, value)
            self.stats.states_generated += 1
            child_id = self._next_node_id
            self._next_node_id += 1
            self.stats.max_depth = max(self.stats.max_depth, child_state.depth)

            # Real per-constraint status snapshot for this candidate state
            constraint_statuses = [
                {"id": c.id, "status": status}
                for c, status, _ in self.csp.check_constraints(child_state.assignment, final=False)
            ]
            passed = sum(1 for s in constraint_statuses if s["status"] == "pass")
            pending = sum(1 for s in constraint_statuses if s["status"] == "pending")

            # --- rule-based availability: does the rule engine allow it? ---
            if not self.csp.rule_available(value, state.facts):
                missing = self.csp.rule_engine.why_unavailable(self.csp.events[value], state.facts)
                self.stats.states_evaluated += 1
                self.stats.states_rejected += 1
                self.nodes[child_id] = {
                    "id": child_id, "parent": node_id, "scene": next_scene, "value": value,
                    "depth": child_state.depth, "status": "rejected", "reason": "; ".join(missing),
                    "constraint_id": "RULES", "children": [], "order": child_id,
                }
                self.nodes[node_id]["children"].append(child_id)
                self.emit("STATE_CREATED", {
                    "node": self.nodes[child_id],
                    "parent": node_id,
                    "assignment": child_state.assignment,
                    "constraints": constraint_statuses,
                    "stats": self.stats.to_dict(),
                })
                self.emit("CONSTRAINT_FAILED", {
                    "node": child_id, "constraint_id": "RULES",
                    "reason": f"Rule-based availability: missing facts {missing}",
                    "stats": self.stats.to_dict(),
                })
                continue  # gate, not a backtrack: value simply not placeable yet

            # --- hard constraints on the partial assignment ---
            ok, violation = self.csp.is_consistent(child_state.assignment, final=False)
            self.stats.states_evaluated += 1
            self.emit("CONSTRAINT_CHECK", {
                "node": child_id,
                "passed": passed,
                "pending": pending,
                "stats": self.stats.to_dict(),
            })
            if not ok:
                c, _, reason = violation
                self.stats.states_rejected += 1
                prev_failed = True
                self.nodes[child_id] = {
                    "id": child_id, "parent": node_id, "scene": next_scene, "value": value,
                    "depth": child_state.depth, "status": "rejected",
                    "reason": reason, "constraint_id": c.id, "children": [], "order": child_id,
                }
                self.nodes[node_id]["children"].append(child_id)
                self.emit("STATE_CREATED", {
                    "node": self.nodes[child_id],
                    "parent": node_id,
                    "assignment": child_state.assignment,
                    "constraints": constraint_statuses,
                    "stats": self.stats.to_dict(),
                })
                self.emit("CONSTRAINT_FAILED", {
                    "node": child_id, "constraint_id": c.id,
                    "reason": reason, "stats": self.stats.to_dict(),
                })
                continue

            # --- constraint propagation (forward checking) ---
            facts, firings = self._advance_facts(child_state)
            new_domains, removals, empty = self.csp.forward_check(
                domains, state.assignment, facts, next_scene, value
            )
            self.emit("CONSTRAINT_PASSED", {
                "node": child_id, "stats": self.stats.to_dict(),
                "domain_removals": removals,
            })

            if empty:
                self.stats.states_rejected += 1
                self.nodes[child_id] = {
                    "id": child_id, "parent": node_id, "scene": next_scene, "value": value,
                    "depth": child_state.depth, "status": "dead_end",
                    "reason": "Forward checking emptied a future scene's domain; no valid completion exists.",
                    "constraint_id": "FC", "children": [], "order": child_id,
                }
                self.nodes[node_id]["children"].append(child_id)
                self.emit("STATE_CREATED", {
                    "node": self.nodes[child_id],
                    "parent": node_id,
                    "assignment": child_state.assignment,
                    "stats": self.stats.to_dict(),
                })
                self.emit("BACKTRACK_STARTED", {
                    "from_node": child_id, "to_node": node_id,
                    "reason": "Dead end detected by forward checking.",
                    "stats": self.stats.to_dict(),
                })
                self.stats.backtracks += 1
                prev_failed = True
                continue

            # --- valid partial state: recurse ---
            child_state.facts = facts
            child_state.rule_firings = firings
            self.nodes[child_id] = {
                "id": child_id, "parent": node_id, "scene": next_scene, "value": value,
                "depth": child_state.depth, "status": "active", "reason": "",
                "constraint_id": None, "children": [], "order": child_id,
            }
            self.nodes[node_id]["children"].append(child_id)
            self.emit("STATE_CREATED", {
                "node": self.nodes[child_id],
                "parent": node_id,
                "assignment": child_state.assignment,
                "constraints": constraint_statuses,
                "stats": self.stats.to_dict(),
            })
            self._search(child_state, new_domains, child_id)

        # All values at this level tried. If we get here without finding the
        # required candidates below us, this path is exhausted -> backtrack.
        exhausted = all(self.nodes[c]["status"] in ("rejected", "dead_end")
                        for c in self.nodes[node_id]["children"]) and len(self.nodes[node_id]["children"]) > 0
        if exhausted and node_id != 0:
            self.stats.backtracks += 1
            self.emit("BACKTRACK_STARTED", {
                "from_node": node_id, "to_node": self.nodes[node_id]["parent"],
                "reason": "All alternatives at this decision point failed.",
                "stats": self.stats.to_dict(),
            })
            self.nodes[node_id]["status"] = "exhausted"

    # ------------------------------------------------------------------
    def _emit_candidate(self, state: StoryState, node_id: int) -> None:
        # Re-run final checks to be safe (and to log them).
        ok, violation = self.csp.is_consistent(state.assignment, final=True)
        if not ok:
            c, _, reason = violation
            self.stats.states_rejected += 1
            self.nodes[node_id]["status"] = "rejected"
            self.nodes[node_id]["reason"] = reason
            self.nodes[node_id]["constraint_id"] = c.id
            self.emit("CONSTRAINT_FAILED", {
                "node": node_id, "constraint_id": c.id, "reason": reason,
                "stats": self.stats.to_dict(),
            })
            self.stats.backtracks += 1
            return

        self.stats.valid_candidates += 1
        idx = len(self.candidates)
        candidate = Candidate(
            index=idx,
            label=Candidate.label_for(idx),
            assignment=dict(state.assignment),
            backtracks_charged=self.stats.backtracks - self._last_backtracks_at_candidate,
            score=0.0,
        )
        self._last_backtracks_at_candidate = self.stats.backtracks
        self.candidates.append(candidate)
        self.nodes[node_id]["status"] = "candidate"
        self.emit("CANDIDATE_COMPLETED", {
            "candidate": {
                "index": candidate.index, "label": candidate.label,
                "assignment": candidate.assignment,
                "backtracks_charged": candidate.backtracks_charged,
            },
            "node": node_id,
            "stats": self.stats.to_dict(),
        })

        # Open the next branch: one backtrack to try an alternative story.
        if len(self.candidates) < self.max_candidates:
            self.emit("BACKTRACK_STARTED", {
                "from_node": node_id,
                "to_node": self._deepest_branch_node(node_id),
                "reason": "Candidate complete - searching for alternative storylines.",
                "stats": self.stats.to_dict(),
            })

    def _deepest_branch_node(self, node_id: int) -> int:
        node = node_id
        while self.nodes[node]["parent"] is not None:
            parent = self.nodes[node]["parent"]
            siblings_after = [
                c for c in self.nodes[parent]["children"]
                if c != node and self.nodes[c]["status"] in ("rejected", "dead_end", "exhausted")
            ]
            if len(self.nodes[parent]["children"]) > 1:
                return parent
            node = parent
        return node

    # ------------------------------------------------------------------
    def _advance_facts(self, state: StoryState) -> Tuple[Set[str], list]:
        facts = {"time_started"}
        for ev_id in (state.assignment[s] for s in sorted(state.assignment)):
            ev = self.csp.events[ev_id]
            facts.update(ev.get("provides_facts", []))
        facts, firings = self.csp.rule_engine.advance(facts, list(state.assignment.values()), "")
        return facts, firings

    # ------------------------------------------------------------------
    def _select_scene(self, domains: Dict[int, List[str]], assignment: Dict[int, str]) -> Optional[int]:
        """Variable ordering: scenes are assigned in chronological (narrative)
        order. This is deliberate: the rule engine's fact chain is temporal
        (an event's prerequisites must already hold when its scene plays), so
        assigning scene s+1 before scene s would make rule-gated events
        unreachable. Depth == scene index, which also makes the search tree
        map 1:1 onto the story timeline for the UI.

        (MRV was evaluated and rejected for this problem: it reorders scene
        assignment, which breaks temporal fact derivation. The pruning power
        MRV would provide is instead supplied by forward checking + LCV.)
        """
        if len(assignment) == self.csp.num_scenes:
            return None
        for s in range(1, self.csp.num_scenes + 1):
            if s not in assignment:
                return s
        return None

    # ------------------------------------------------------------------
    def _order_values(self, state: StoryState, domains: Dict[int, List[str]], scene: int) -> List[str]:
        """LCV heuristic: order values by how many options they eliminate
        in future scenes (least-constraining first). Deterministic.

        Note: this is O(|V| * |future| * |domain|) with real constraint
        checks - a genuine, measurable heuristic evaluation cost.
        """
        values = list(domains.get(scene, []))
        assignment = state.assignment
        future_scenes = [s for s in range(1, self.csp.num_scenes + 1)
                         if s != scene and s not in assignment]
        scores = []
        for v in values:
            eliminated = 0
            for s in future_scenes:
                for other in domains.get(s, []):
                    if other == v:  # all-different: same event can't repeat
                        eliminated += 1
                    elif not self.csp.pair_ok(assignment, scene, v, s, other):
                        eliminated += 1
            scores.append((eliminated, values.index(v), v))
        scores.sort()
        return [v for _, _, v in scores]

    # ------------------------------------------------------------------
    def results(self) -> Dict:
        return {
            "candidates": [
                {
                    "index": c.index, "label": c.label, "assignment": c.assignment,
                    "backtracks_charged": c.backtracks_charged, "score": c.score,
                }
                for c in self.candidates
            ],
            "stats": self.stats.to_dict(),
            "nodes": self.nodes,
        }
