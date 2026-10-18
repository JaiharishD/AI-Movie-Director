"""Constraint model.

A Constraint knows how to check itself against a (possibly partial) scene
assignment. Checking returns one of three statuses:

    "pass"     - the constraint is satisfied (given what is assigned so far)
    "pending"  - not enough information yet (shown as "-" in the UI)
    "fail"     - the constraint is violated

This three-valued logic is what makes partial states visible in the UI:
a state can be alive ("pending") without yet being provably valid.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

PHASE_ORDER = ["setup", "rising", "climax", "resolution"]


@dataclass
class Constraint:
    id: str
    ctype: str
    params: Dict[str, Any]
    description: str
    formal: str
    beginner: str
    source: str  # structural | rulebook | user | genre | ending
    pairwise_relevant: bool = True  # False for completion-only count checks

    # ------------------------------------------------------------------
    def check(
        self,
        assignment: Dict[int, str],
        events: Dict[str, Dict],
        num_scenes: int,
        final: bool = False,
    ) -> Tuple[str, str]:
        """Check this constraint against an assignment.

        `assignment` maps 1-based scene index -> event id (only assigned
        scenes are present). `final=True` means the assignment is complete,
        so "pending" is no longer allowed for satisfiability-style checks.
        """
        handler = getattr(self, "_check_" + self.ctype)
        return handler(assignment, events, num_scenes, final)

    # ------------------------------------------------------------------
    # helpers
    def _scenes_of(self, assignment, selector, events):
        """Resolve an event selector: an event id, or {"tag": tag}."""
        if isinstance(selector, dict) and "tag" in selector:
            tag = selector["tag"]
            return sorted(s for s, e in assignment.items() if tag in events[e].get("tags", []))
        return sorted(s for s, e in assignment.items() if e == selector)

    # ------------------------------------------------------------------
    # constraint type implementations
    def _check_all_different(self, assignment, events, num_scenes, final):
        seen = {}
        for scene, ev in assignment.items():
            if ev in seen:
                return "fail", f"Event '{ev}' appears in both scene {seen[ev]} and scene {scene}."
            seen[ev] = scene
        return "pass", "All placed events are distinct."

    def _check_phase_order(self, assignment, events, num_scenes, final):
        scenes = sorted(assignment)
        for i in range(len(scenes) - 1):
            a, b = scenes[i], scenes[i + 1]
            pa = PHASE_ORDER.index(events[assignment[a]]["phase"])
            pb = PHASE_ORDER.index(events[assignment[b]]["phase"])
            if pa > pb:
                return (
                    "fail",
                    f"Phase regression: '{events[assignment[a]]['label']}' (scene {a}, "
                    f"{events[assignment[a]]['phase']}) cannot come after scene {b} which is "
                    f"'{events[assignment[b]]['phase']}'.",
                )
        return "pass", "Placed scenes respect the phase order (setup -> rising -> climax -> resolution)."

    def _check_scene_phase(self, assignment, events, num_scenes, final):
        scene = self.params["scene"]
        if scene == "last":
            scene = num_scenes
        phase = self.params["phase"]
        if scene not in assignment:
            return "pending", f"Scene {scene} not assigned yet."
        ev = events[assignment[scene]]
        if ev["phase"] != phase:
            return (
                "fail",
                f"Scene {scene} must be a {phase} event, but '{ev['label']}' is {ev['phase']}.",
            )
        return "pass", f"Scene {scene} is '{ev['label']}' ({ev['phase']}) as required."

    def _check_min_scene(self, assignment, events, num_scenes, final):
        ev_id = self.params["event"]
        if ev_id not in assignment.values():
            return "pending", f"'{ev_id}' not placed yet."
        scene = next(s for s, e in assignment.items() if e == ev_id)
        if scene < self.params["min"]:
            return (
                "fail",
                f"'{events[ev_id]['label']}' placed at scene {scene}, but it cannot occur "
                f"before scene {self.params['min']}.",
            )
        return "pass", f"'{events[ev_id]['label']}' at scene {scene} >= {self.params['min']}."

    def _check_max_scene(self, assignment, events, num_scenes, final):
        ev_id = self.params["event"]
        if ev_id not in assignment.values():
            return "pending", f"'{ev_id}' not placed yet."
        scene = next(s for s, e in assignment.items() if e == ev_id)
        if scene > self.params["max"]:
            return (
                "fail",
                f"'{events[ev_id]['label']}' placed at scene {scene}, but it must occur "
                f"no later than scene {self.params['max']}.",
            )
        return "pass", f"'{events[ev_id]['label']}' at scene {scene} <= {self.params['max']}."

    def _check_precedence(self, assignment, events, num_scenes, final):
        before_scenes = self._scenes_of(assignment, self.params["before"], events)
        after_scenes = self._scenes_of(assignment, self.params["after"], events)
        require_after = self.params.get("require_after", False)
        label_b = self._selector_label(self.params["before"], events)
        label_a = self._selector_label(self.params["after"], events)
        if not after_scenes:
            return "pending", f"'{label_a}' not placed yet."
        if not before_scenes:
            if require_after and final:
                return (
                    "fail",
                    f"'{label_a}' occurs but '{label_b}' never does; the story is incomplete.",
                )
            return "pending", f"'{label_b}' not placed yet."
        if max(before_scenes) >= min(after_scenes):
            return (
                "fail",
                f"'{label_b}' must occur before '{label_a}' "
                f"(found at scenes {before_scenes} vs {after_scenes}).",
            )
        return "pass", f"'{label_b}' (scene {before_scenes}) precedes '{label_a}' (scene {after_scenes})."

    def _check_require_event(self, assignment, events, num_scenes, final):
        ev_id = self.params["event"]
        if ev_id in assignment.values():
            scene = next(s for s, e in assignment.items() if e == ev_id)
            return "pass", f"Required event '{events[ev_id]['label']}' is placed at scene {scene}."
        if final:
            return "fail", f"Required event '{events[ev_id]['label']}' is missing from the story."
        return "pending", f"Required event '{events[ev_id]['label']}' not placed yet."

    def _check_forbid_event(self, assignment, events, num_scenes, final):
        ev_id = self.params["event"]
        if ev_id in assignment.values():
            scene = next(s for s, e in assignment.items() if e == ev_id)
            return "fail", f"Forbidden event '{events[ev_id]['label']}' was placed at scene {scene}."
        return "pending" if not final else "pass", f"Forbidden event '{events[ev_id]['label']}' not used."

    def _check_require_one_of(self, assignment, events, num_scenes, final):
        options = self.params["events"]
        present = [e for e in options if e in assignment.values()]
        if present:
            names = ", ".join(events[e]["label"] for e in present)
            return "pass", f"At least one required option present: {names}."
        if final:
            names = ", ".join(events[e]["label"] for e in options)
            return "fail", f"None of the required options are in the story (need one of: {names})."
        return "pending", "None of the options placed yet."

    def _check_tag_count_range(self, assignment, events, num_scenes, final):
        tag = self.params["tag"]
        lo = self.params.get("min", 0)
        hi = self.params.get("max")
        placed = [s for s, e in assignment.items() if tag in events[e].get("tags", [])]
        if hi is not None and len(placed) > hi:
            names = ", ".join(events[assignment[s]]["label"] for s in placed)
            return "fail", f"At most {hi} event(s) with tag '{tag}' allowed, but {len(placed)} placed: {names}."
        if len(placed) < lo:
            if final:
                return "fail", f"Need at least {lo} event(s) with tag '{tag}', found {len(placed)}."
            return "pending", f"{len(placed)}/{lo} event(s) with tag '{tag}' placed so far."
        return "pass", f"{len(placed)} event(s) with tag '{tag}' placed (allowed range {lo}-{hi})."

    def _check_require_tag_count(self, assignment, events, num_scenes, final):
        tag = self.params["tag"]
        needed = self.params["count"]
        placed = [s for s, e in assignment.items() if tag in events[e].get("tags", [])]
        if len(placed) >= needed:
            return "pass", f"{len(placed)} event(s) with tag '{tag}' placed (need {needed})."
        if final:
            return "fail", f"Only {len(placed)} event(s) with tag '{tag}' placed; need {needed}."
        return "pending", f"{len(placed)}/{needed} event(s) with tag '{tag}' placed so far."

    # ------------------------------------------------------------------
    @staticmethod
    def _selector_label(selector, events):
        if isinstance(selector, dict) and "tag" in selector:
            return f"any '{selector['tag']}' event"
        return events.get(selector, {}).get("label", selector)

    # ------------------------------------------------------------------
    def to_dict(self):
        return {
            "id": self.id,
            "type": self.ctype,
            "params": self.params,
            "description": self.description,
            "formal": self.formal,
            "beginner": self.beginner,
            "source": self.source,
        }

    @classmethod
    def from_dict(cls, d):
        return cls(
            id=d["id"],
            ctype=d["type"],
            params=d.get("params", {}),
            description=d.get("description", d["id"]),
            formal=d.get("formal", ""),
            beginner=d.get("beginner", ""),
            source=d.get("source", "structural"),
        )
