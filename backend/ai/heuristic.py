"""Heuristic Evaluation (FOAI Unit II): explicit, deterministic scoring.

Every valid candidate story is scored on six components (total 100):

    Story Structure        20 pts   - phase pacing matches the ideal arc
    Conflict Progression   20 pts   - tension rises and peaks at the climax
    Character Development  15 pts   - hero arc, cast richness, villain presence
    Required Events        15 pts   - producer constraints + enrichment beats
    Twist Quality          15 pts   - present, well-placed, and earned
    Ending Consistency     15 pts   - well-placed ending after a real climax

Every point is itemized so the UI can show exactly how the score was
computed. No randomness anywhere.
"""

from __future__ import annotations

from typing import Dict, List

from ..models.story_state import Candidate

COMPONENT_MAX = {
    "Story Structure": 20,
    "Conflict Progression": 20,
    "Character Development": 15,
    "Required Events": 15,
    "Twist Quality": 15,
    "Ending Consistency": 15,
}

ENRICHMENT_BEATS = ["witness_interview", "false_lead", "setback", "secret_discovery", "villain_threat"]
IDEAL_PHASE_PROFILE = {"setup": 2, "rising": 5, "climax": 2, "resolution": 1}


class HeuristicEvaluator:
    def __init__(self, events: Dict[str, Dict], num_scenes: int):
        self.events = events
        self.num_scenes = num_scenes

    # ------------------------------------------------------------------
    def evaluate(self, candidate: Candidate) -> Dict:
        assignment = candidate.assignment
        scenes = sorted(assignment)
        evs = [self.events[assignment[s]] for s in scenes]
        ids = [assignment[s] for s in scenes]

        breakdown: List[Dict] = []
        breakdown.append(self._story_structure(scenes, evs))
        breakdown.append(self._conflict_progression(scenes, evs))
        breakdown.append(self._character_development(scenes, evs))
        breakdown.append(self._required_events(assignment, evs))
        breakdown.append(self._twist_quality(scenes, evs))
        breakdown.append(self._ending_consistency(scenes, evs))

        total = sum(c["earned"] for c in breakdown)
        return {
            "total": total,
            "breakdown": breakdown,
            "scene_contributions": self._scene_contributions(scenes, evs),
        }

    # ------------------------------------------------------------------
    # Component 1: Story Structure (20)
    def _story_structure(self, scenes, evs) -> Dict:
        items = []
        counts = {p: 0 for p in IDEAL_PHASE_PROFILE}
        for e in evs:
            counts[e["phase"]] += 1
        penalties = {"setup": 3, "rising": 2, "climax": 3, "resolution": 4}
        for phase, ideal in IDEAL_PHASE_PROFILE.items():
            diff = abs(counts[phase] - ideal)
            pts = max(0, 5 - diff * penalties[phase] / 1)
            pts = round(min(5.0, pts), 1)
            detail = f"{counts[phase]} {phase} scene(s), target {ideal}"
            if diff == 0:
                detail += " - ideal pacing"
            items.append({"criterion": f"{phase.capitalize()} pacing", "detail": detail,
                          "points": pts, "max": 5})
        earned = round(sum(i["points"] for i in items), 1)
        return {"component": "Story Structure", "max": COMPONENT_MAX["Story Structure"],
                "earned": earned, "items": items}

    # ------------------------------------------------------------------
    # Component 2: Conflict Progression (20)
    def _conflict_progression(self, scenes, evs) -> Dict:
        deltas = [e["conflict_delta"] for e in evs]
        total = sum(deltas)
        items = []

        pts = round(max(0.0, 10 - abs(total - 30)), 1)
        items.append({"criterion": "Overall intensity", "detail": f"Total conflict units = {total} (target ~30)",
                      "points": pts, "max": 10})

        pairs = list(zip(deltas[:-1], deltas[1:]))
        rising = sum(1 for a, b in pairs[:-1] if b >= a) if len(pairs) > 1 else 0
        denom = max(1, len(pairs) - 1)
        pts = round(6 * rising / denom, 1)
        items.append({"criterion": "Escalation", "detail": f"{rising}/{denom} scene-to-scene transitions keep or raise tension",
                      "points": pts, "max": 6})

        climax_idx = [i for i, e in enumerate(evs) if e["phase"] == "climax"]
        peak_val = max(deltas)
        if climax_idx and any(deltas[i] == peak_val for i in climax_idx):
            pts, detail = 4.0, "Peak tension occurs at a climax scene"
        elif climax_idx:
            pts, detail = 2.0, "Climax present but the peak tension sits in the rising action"
        else:
            pts, detail = 0.0, "No climax-phase scene"
        items.append({"criterion": "Climactic peak", "detail": detail, "points": pts, "max": 4})

        earned = round(sum(i["points"] for i in items), 1)
        return {"component": "Conflict Progression", "max": COMPONENT_MAX["Conflict Progression"],
                "earned": earned, "items": items}

    # ------------------------------------------------------------------
    # Component 3: Character Development (15)
    def _character_development(self, scenes, evs) -> Dict:
        items = []
        hero_scenes = sum(1 for e in evs if "hero" in e.get("character_focus", []))
        pts = round(min(7.0, 7 * hero_scenes / 6), 1)
        items.append({"criterion": "Hero arc presence",
                      "detail": f"Hero features in {hero_scenes} of {len(evs)} scenes",
                      "points": pts, "max": 7})

        supporting = set()
        for e in evs:
            for c in e.get("character_focus", []):
                if c not in ("hero", "villain"):
                    supporting.add(c)
        pts = round(min(5.0, 1 + len(supporting)), 1)
        items.append({"criterion": "Supporting cast richness",
                      "detail": f"{len(supporting)} distinct supporting character(s) featured: {', '.join(sorted(supporting)) or 'none'}",
                      "points": pts, "max": 5})

        villain_scenes = sum(1 for e in evs if "villain" in e.get("character_focus", []))
        pts = 3.0 if villain_scenes >= 2 else (1.0 if villain_scenes == 1 else 0.0)
        items.append({"criterion": "Villain presence",
                      "detail": f"Villain features in {villain_scenes} scene(s)",
                      "points": pts, "max": 3})

        earned = round(sum(i["points"] for i in items), 1)
        return {"component": "Character Development", "max": COMPONENT_MAX["Character Development"],
                "earned": earned, "items": items}

    # ------------------------------------------------------------------
    # Component 4: Required Events (15)
    def _required_events(self, assignment, evs) -> Dict:
        items = []
        required = self._required_event_ids()
        present = sum(1 for r in required if r in assignment.values())
        pts = round(10 * present / len(required), 1) if required else 10.0
        items.append({"criterion": "Producer-required events",
                      "detail": f"{present}/{len(required)} required events present (all valid candidates satisfy these)",
                      "points": pts, "max": 10})

        enrichment = [b for b in ENRICHMENT_BEATS if b in assignment.values()]
        pts = round(5 * len(enrichment) / len(ENRICHMENT_BEATS), 1)
        names = ", ".join(self.events[b]["label"] for b in enrichment) or "none"
        items.append({"criterion": "Enrichment beats",
                      "detail": f"{len(enrichment)}/{len(ENRICHMENT_BEATS)} optional depth beats: {names}",
                      "points": pts, "max": 5})

        earned = round(sum(i["points"] for i in items), 1)
        return {"component": "Required Events", "max": COMPONENT_MAX["Required Events"],
                "earned": earned, "items": items}

    def _required_event_ids(self) -> List[str]:
        """Required = events demanded by rulebook N-constraints (they encode
        the minimal classical structure)."""
        return ["introduction", "investigation", "final_confrontation"]

    # ------------------------------------------------------------------
    # Component 5: Twist Quality (15)
    def _twist_quality(self, scenes, evs) -> Dict:
        items = []
        twist_positions = [s for s, e in zip(scenes, evs) if e.get("is_twist")]
        pts = 6.0 if twist_positions else 0.0
        items.append({"criterion": "Twist present",
                      "detail": "A twist event is in the story" if twist_positions else "No twist event",
                      "points": pts, "max": 6})

        if twist_positions:
            t = min(twist_positions)
            if t >= 7:
                pts, detail = 5.0, f"Twist lands late (scene {t}) - maximum impact"
            elif t >= 4:
                pts, detail = 3.0, f"Twist at scene {t} - mid-story impact"
            else:
                pts, detail = 1.0, f"Twist at scene {t} - too early to build on"
        else:
            pts, detail = 0.0, "No twist to place"
        items.append({"criterion": "Twist placement", "detail": detail, "points": pts, "max": 5})

        discovery_before = any(
            ("discovery" in e.get("tags", []) or "false_lead" in e.get("tags", []))
            for s, e in zip(scenes, evs)
            if twist_positions and s < min(twist_positions)
        )
        pts = 4.0 if discovery_before else 0.0
        items.append({"criterion": "Twist earned by setup",
                      "detail": "A discovery precedes the twist, so it feels earned" if discovery_before
                                else "No discovery precedes the twist",
                      "points": pts, "max": 4})

        earned = round(sum(i["points"] for i in items), 1)
        return {"component": "Twist Quality", "max": COMPONENT_MAX["Twist Quality"],
                "earned": earned, "items": items}

    # ------------------------------------------------------------------
    # Component 6: Ending Consistency (15)
    def _ending_consistency(self, scenes, evs) -> Dict:
        items = []
        ending_scene = next((s for s, e in zip(scenes, evs) if e.get("is_ending")), None)
        if ending_scene == self.num_scenes:
            pts, detail = 5.0, f"Ending closes the film at scene {ending_scene} (the final scene)"
        elif ending_scene is not None:
            pts, detail = 3.0, f"Ending at scene {ending_scene} leaves scene {self.num_scenes} unresolved"
        else:
            pts, detail = 0.0, "No ending scene"
        items.append({"criterion": "Ending placement", "detail": detail, "points": pts, "max": 5})

        confrontation_scene = next(
            (s for s, e in zip(scenes, evs) if e["id"] == "final_confrontation"), None)
        if confrontation_scene is not None and ending_scene is not None:
            gap = ending_scene - confrontation_scene
            pts, detail = (5.0, f"Confrontation at scene {confrontation_scene} gives {gap} scene(s) of resolution") \
                if gap >= 1 else (2.0, "Confrontation immediately precedes the ending")
        else:
            pts, detail = 0.0, "No final confrontation"
        items.append({"criterion": "Climax-to-ending breathing room", "detail": detail, "points": pts, "max": 5})

        pts = 5.0
        items.append({"criterion": "Requested ending honored",
                      "detail": "The story uses exactly the producer's requested ending (guaranteed by constraint checks)",
                      "points": pts, "max": 5})

        earned = round(sum(i["points"] for i in items), 1)
        return {"component": "Ending Consistency", "max": COMPONENT_MAX["Ending Consistency"],
                "earned": earned, "items": items}

    # ------------------------------------------------------------------
    def _scene_contributions(self, scenes, evs) -> Dict[int, float]:
        """Per-scene score contribution (displayed on each scene card).

        Formula: conflict_delta + twist bonus (3) + enrichment bonus (1)
        + ending bonus (2). Deterministic and explainable.
        """
        contrib: Dict[int, float] = {}
        for s, e in zip(scenes, evs):
            pts = float(e["conflict_delta"])
            if e.get("is_twist"):
                pts += 3
            if e["id"] in ENRICHMENT_BEATS:
                pts += 1
            if e.get("is_ending"):
                pts += 2
            contrib[s] = pts
        return contrib
