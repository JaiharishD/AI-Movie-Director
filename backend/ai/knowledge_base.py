"""Knowledge Base: loads the story universe from /knowledge and instantiates
it for a specific producer request.

This module is the Knowledge Representation layer (FOAI Unit IV):
- characters, events, rules and constraint templates are stored declaratively
  as JSON (the "knowledge base")
- a request instantiates a concrete mini-world: hero, villain, supporting
  cast, the enabled rule set, and the generated constraint set.
"""

from __future__ import annotations

import json
import os
from typing import Any, Dict, List, Optional

from ..models.constraint import Constraint

KNOWLEDGE_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "knowledge")


def _load(name: str) -> Dict:
    with open(os.path.join(KNOWLEDGE_DIR, name), "r", encoding="utf-8") as f:
        return json.load(f)


class KnowledgeBase:
    """Global, request-independent knowledge (the whole story universe)."""

    def __init__(self):
        self.characters = _load("characters.json")
        self.events_raw = _load("events.json")
        self.rules_raw = _load("rules.json")
        self.constraints_raw = _load("constraints.json")
        self.goals_raw = _load("goals.json")
        self.titles_raw = _load("titles.json")

        self.events: Dict[str, Dict] = {e["id"]: e for e in self.events_raw["events"]}
        self.event_order: List[str] = [e["id"] for e in self.events_raw["events"]]
        self.num_scenes: int = self.events_raw["num_scenes"]
        self.rules: List[Dict] = self.rules_raw["rules"]

    # ------------------------------------------------------------------
    # metadata for the producer form
    def meta(self) -> Dict:
        return {
            "genres": [
                {"id": "mystery", "label": "Mystery"},
                {"id": "thriller", "label": "Thriller"},
                {"id": "adventure", "label": "Adventure"},
                {"id": "horror", "label": "Horror"},
                {"id": "sci_fi", "label": "Sci-Fi"},
                {"id": "fantasy", "label": "Fantasy"},
                {"id": "action", "label": "Action"},
            ],
            "heroes": [
                {"id": h["id"], "label": h["name"], "description": h["description"]}
                for h in self.characters["heroes"]
            ],
            "villains": [
                {"id": v["id"], "label": v["name"], "description": v["description"]}
                for v in self.characters["villains"]
            ],
            "goals": [
                {"id": g["id"], "label": g["label"], "description": g["description"], "genres": g["genres"]}
                for g in self.goals_raw["goals"]
            ],
            "default_goal_by_genre": self.goals_raw["default_goal_by_genre"],
            "endings": [
                {"id": "happy", "label": "Happy"},
                {"id": "tragic", "label": "Tragic"},
                {"id": "twist", "label": "Twist"},
                {"id": "open", "label": "Open-ended"},
            ],
            "complexities": [
                {"id": "easy", "label": "Easy"},
                {"id": "medium", "label": "Medium"},
                {"id": "hard", "label": "Hard"},
            ],
            "constraint_options": [
                {
                    "id": opt_id,
                    "description": opt["description"],
                    "beginner": opt["beginner"],
                }
                for opt_id, opt in self.constraints_raw["user_options"].items()
            ],
            "num_scenes": self.num_scenes,
        }

    # ------------------------------------------------------------------
    def global_kb(self) -> Dict:
        """The full knowledge base for the Knowledge Base page."""
        return {
            "characters": self.characters,
            "events": self.events_raw["events"],
            "rules": self.rules,
            "constraint_templates": {
                "structural": self.constraints_raw["structural"],
                "rulebook": self.constraints_raw["rulebook"],
            },
            "num_scenes": self.num_scenes,
        }

    # ------------------------------------------------------------------
    # instantiation for one producer request
    def instantiate(self, request: Dict) -> Dict:
        """Build the concrete world for a request: cast, rules, constraints."""
        hero = next(h for h in self.characters["heroes"] if h["id"] == request["hero"])
        villain = next(v for v in self.characters["villains"] if v["id"] == request["villain"])
        goal = next(
            (g for g in self.goals_raw["goals"] if g["id"] == request.get("goal")),
            None,
        )
        genre = request["genre"]

        # Supporting cast: deterministic selection (no randomness).
        supporting_ids = ["assistant", "witness", "suspect", "authority"]
        if villain["id"] in ("villain_organization", "villain_unknown", "villain_rival") or genre in (
            "thriller",
            "mystery",
        ):
            supporting_ids.append("insider")

        cast = {
            "hero": {"role": "hero", "name": hero["name"], "description": hero["description"]},
            "villain": {"role": "villain", "name": villain["name"], "description": villain["description"]},
        }
        for sid in supporting_ids:
            sp = next(s for s in self.characters["supporting"] if s["id"] == sid)
            cast[sid] = {"role": "supporting", "name": sp["name"], "description": sp["description"]}

        # Character traits used by trait-conditional rules (knowledge representation).
        traits = {"hero": hero["id"], "villain": villain["id"]}

        constraints = self._generate_constraints(request, villain)

        return {
            "cast": cast,
            "traits": traits,
            "hero": hero,
            "villain": villain,
            "goal": goal,
            "constraints": constraints,
        }

    # ------------------------------------------------------------------
    def _generate_constraints(self, request: Dict, villain: Dict) -> List[Constraint]:
        """Convert producer requirements into machine-checkable constraints.

        This is the requirement -> constraint compilation step shown on the
        "Requirement Analysis" page. Ordering is deterministic, and so are IDs.
        """
        constraints: List[Constraint] = []
        counter = {"n": 0}

        def next_id() -> str:
            counter["n"] += 1
            return f"C{counter['n']}"

        def add(template: Dict, source: str, rename: bool = True) -> None:
            params = template.get("params", {})
            constraints.append(
                Constraint(
                    id=next_id() if rename else template["id"],
                    ctype=template["type"],
                    params=params,
                    description=template["description"],
                    formal=template.get("formal", template["type"]),
                    beginner=template.get("beginner", ""),
                    source=source,
                )
            )

        # 1. Rulebook constraints (universal narrative laws).
        for tpl in self.constraints_raw["rulebook"]:
            add(tpl, "rulebook")

        # 2. Structural constraints.
        for tpl in self.constraints_raw["structural"]:
            add(tpl, "structural")

        # 3. Ending constraint (from the producer's ending choice).
        ending = request["ending"]
        add(dict(self.constraints_raw["endings"][ending]), "ending")

        # 4. User-selected constraints, in the option order of the JSON.
        for opt_id in request.get("constraints", []):
            tpl = self.constraints_raw["user_options"].get(opt_id)
            if tpl:
                add(dict(tpl), "user")

        # 5. Genre-derived constraints.
        for tpl in self.constraints_raw["genre_rules"].get(request["genre"], []):
            add(dict(tpl), "genre")

        return constraints
