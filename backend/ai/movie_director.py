"""Movie Director: the rational agent that plans the movie.

Pipeline (each stage emits real events for the UI):

    1. analyze()        - requirement analysis: producer request -> goals
    2. build_problem()  - knowledge base instantiation + CSP definition +
                          initial constraint propagation
    3. run_search()     - backtracking state-space search (or BFS/DFS for
                          comparison), emitting search events
    4. evaluate()       - explicit heuristic scoring of valid candidates
    5. select()         - rational decision: argmax score with tie-breaks
    6. report()         - AI decision report generated from actual data
"""

from __future__ import annotations

import threading
import time
from typing import Callable, Dict, List, Optional

from .backtracking import BacktrackingSearch
from .csp import StoryCSP
from .heuristic import HeuristicEvaluator
from .knowledge_base import KnowledgeBase
from .rule_engine import RuleEngine
from .search import BFSSearch, DFSSearch
from ..models.story_state import Candidate

ALGORITHMS = {
    "backtracking": BacktrackingSearch,
    "bfs": BFSSearch,
    "dfs": DFSSearch,
}

COMPLEXITY_BUDGET = {
    "easy": {"max_candidates": 2, "max_nodes": 4000},
    "medium": {"max_candidates": 4, "max_nodes": 8000},
    "hard": {"max_candidates": 6, "max_nodes": 12000},
}


class MovieDirector:
    def __init__(self, request: Dict, emitter: Optional[Callable[[str, dict], None]] = None,
                 pace_ms: int = 0):
        self.request = request
        self.kb = KnowledgeBase()
        self.pace_ms = max(0, int(pace_ms))
        self._events: List[Dict] = []
        self._seq = 0
        self._lock = threading.Lock()
        if emitter is None:
            emitter = self._default_emit
        self._emit_fn = emitter

        # stages
        self.instant: Dict = {}
        self.rule_engine: Optional[RuleEngine] = None
        self.csp: Optional[StoryCSP] = None
        self.search = None
        self.candidates: List[Candidate] = []
        self.evaluations: Dict[int, Dict] = {}
        self.selected: Optional[int] = None
        self.title = ""

    # ------------------------------------------------------------------
    # event plumbing
    def _default_emit(self, etype: str, data: dict) -> None:
        with self._lock:
            self._seq += 1
            self._events.append({"seq": self._seq, "type": etype, "data": data})
        if self.pace_ms:
            time.sleep(self.pace_ms / 1000.0)

    def events_since(self, since: int) -> List[Dict]:
        with self._lock:
            return [e for e in self._events if e["seq"] > since]

    # ------------------------------------------------------------------
    # Stage 1: requirement analysis
    def analyze(self) -> Dict:
        r = self.request
        goal = next((g for g in self.kb.goals_raw["goals"] if g["id"] == r.get("goal")), None)
        if goal is None:
            gid = self.kb.goals_raw["default_goal_by_genre"][r["genre"]]
            goal = next(g for g in self.kb.goals_raw["goals"] if g["id"] == gid)
        hero = next(h for h in self.kb.characters["heroes"] if h["id"] == r["hero"])
        villain = next(v for v in self.kb.characters["villains"] if v["id"] == r["villain"])

        required_events: List[Dict] = []
        # from constraints (user + genre + ending)
        for c in self.instant["constraints"]:
            t = c.ctype
            if t == "require_event":
                ev = self.kb.events[c.params["event"]]
                required_events.append({"id": ev["id"], "label": ev["label"],
                                        "source": c.source, "constraint": c.id})
            elif t == "require_tag_count":
                required_events.append({"id": f"tag:{c.params['tag']}",
                                        "label": f"Any event tagged '{c.params['tag']}' (x{c.params['count']})",
                                        "source": c.source, "constraint": c.id})
            elif t == "require_one_of":
                names = ", ".join(self.kb.events[e]["label"] for e in c.params["events"])
                required_events.append({"id": f"one_of:{'-'.join(c.params['events'])}",
                                        "label": f"One of: {names}", "source": c.source,
                                        "constraint": c.id})

        budget = COMPLEXITY_BUDGET[r["complexity"]]
        return {
            "genre": r["genre"],
            "hero": {"id": hero["id"], "label": hero["name"]},
            "villain": {"id": villain["id"], "label": villain["name"]},
            "goal": {"id": goal["id"], "label": goal["label"], "description": goal["description"]},
            "ending": r["ending"],
            "complexity": r["complexity"],
            "search_budget": {
                "max_candidates": budget["max_candidates"],
                "max_nodes": budget["max_nodes"],
                "explanation": f"The producer set complexity to '{r['complexity']}', so the agent will "
                               f"explore up to {budget['max_nodes']} states and collect up to "
                               f"{budget['max_candidates']} complete valid stories before evaluation.",
            },
            "user_constraints": [
                next(({"id": c.id, "description": c.description} for c in self.instant["constraints"]
                      if c.source == "user" and c.description.startswith(opt_desc)), {"id": "?", "description": opt_desc})
                for opt_desc in [self._desc_of_opt(oid) for oid in r.get("constraints", [])]
            ],
            "required_events": required_events,
            "num_scenes": self.kb.num_scenes,
        }

    def _desc_of_opt(self, opt_id: str) -> str:
        return self.kb.constraints_raw["user_options"].get(opt_id, {}).get("description", opt_id)

    # ------------------------------------------------------------------
    # Stage 2: knowledge base + CSP
    def build_problem(self) -> Dict:
        instant = self.kb.instantiate(self.request)
        self.instant = instant
        self.rule_engine = RuleEngine(self.kb.rules, instant["traits"])
        self.csp = StoryCSP(
            constraints=instant["constraints"],
            events=self.kb.events,
            event_order=self.kb.event_order,
            num_scenes=self.kb.num_scenes,
            rule_engine=self.rule_engine,
        )
        return self.csp_view()

    def csp_view(self) -> Dict:
        """Variables, domains, and constraints for the CSP Visualizer page."""
        domains = {}
        for scene in range(1, self.kb.num_scenes + 1):
            values = self.csp.initial_domains[scene]
            domains[scene] = []
            for v in values:
                ev = self.kb.events[v]
                missing = self.rule_engine.why_unavailable(ev, {"time_started"})
                domains[scene].append({
                    "id": v, "label": ev["label"],
                    "initially_available": not missing,
                    "blocked_by": missing,
                })
        return {
            "variables": [{"scene": s, "name": f"scene_{s}"} for s in range(1, self.kb.num_scenes + 1)],
            "domains": domains,
            "constraints": [c.to_dict() for c in self.csp.constraints],
            "rule_gate_note": "Domains above show POSITION windows. During search, the rule engine "
                              "further restricts which events are placeable (e.g. Villain Reveal "
                              "cannot be placed until Evidence or a Secret has been found).",
        }

    # ------------------------------------------------------------------
    # Stage 3: search
    def run_search(self, algorithm: str = "backtracking") -> List[Candidate]:
        budget = COMPLEXITY_BUDGET[self.request["complexity"]]
        cls = ALGORITHMS.get(algorithm, BacktrackingSearch)
        if cls is BacktrackingSearch:
            self.search = cls(
                self.csp, self._emit_fn,
                max_nodes=budget["max_nodes"],
                max_candidates=budget["max_candidates"],
            )
        else:
            self.search = cls(self.csp, self._emit_fn,
                              max_nodes=min(budget["max_nodes"], 3000),
                              max_candidates=budget["max_candidates"])
        self.candidates = self.search.run()
        return self.candidates

    # ------------------------------------------------------------------
    # Stage 4: heuristic evaluation
    def evaluate(self) -> Dict[int, Dict]:
        evaluator = HeuristicEvaluator(self.kb.events, self.kb.num_scenes)
        for c in self.candidates:
            self.evaluations[c.index] = evaluator.evaluate(c)
            c.score = self.evaluations[c.index]["total"]
            for comp in self.evaluations[c.index]["breakdown"]:
                self._emit_fn("HEURISTIC_COMPONENT", {
                    "candidate": {"index": c.index, "label": c.label},
                    "component": comp["component"],
                    "earned": comp["earned"],
                    "max": comp["max"],
                })
            self._emit_fn("SCORE_CALCULATED", {
                "candidate": {"index": c.index, "label": c.label},
                "score": c.score,
                "breakdown": self.evaluations[c.index]["breakdown"],
            })
        return self.evaluations

    # ------------------------------------------------------------------
    # Stage 5: rational selection
    def select(self) -> Optional[int]:
        if not self.candidates:
            return None
        # Rational decision: maximize score; deterministic tie-breaks:
        # higher score > fewer backtracks charged > earlier discovery.
        best = min(
            self.candidates,
            key=lambda c: (-c.score, c.backtracks_charged, c.index),
        )
        self.selected = best.index
        self.title = self._generate_title(best)
        self._emit_fn("CANDIDATE_SELECTED", {
            "candidate": {"index": best.index, "label": best.label, "score": best.score,
                          "assignment": best.assignment},
            "reason": self._selection_reason(best),
            "title": self.title,
        })
        return self.selected

    def _selection_reason(self, best: Candidate) -> str:
        others = [c for c in self.candidates if c.index != best.index]
        text = (f"Candidate {best.label} achieved the highest heuristic score "
                f"({best.score:g}/100) among {len(self.candidates)} valid candidates.")
        if others:
            runner = max(others, key=lambda c: c.score)
            diff = round(best.score - runner.score, 1)
            # find the components that decided the outcome
            diffs = []
            for mine, theirs in zip(self.evaluations[best.index]["breakdown"],
                                    self.evaluations[runner.index]["breakdown"]):
                d = round(mine["earned"] - theirs["earned"], 1)
                if abs(d) >= 0.1:
                    diffs.append(f"{mine['component']} ({'+' if d > 0 else ''}{d:g})")
            if diffs:
                text += (f" It beat the runner-up (Candidate {runner.label}, {runner.score:g}) by "
                         f"{diff:g} points, decided mainly by: " + "; ".join(diffs) + ".")
            else:
                text += f" It tied Candidate {runner.label} on score and won the deterministic tie-break (fewer backtracks: {best.backtracks_charged} vs {runner.backtracks_charged})."
        return text

    # ------------------------------------------------------------------
    # deterministic rule-based title (no randomness, no generation)
    def _generate_title(self, best: Candidate) -> str:
        t = self.kb.titles_raw
        genre = self.request["genre"]
        hero_rank = [h["id"] for h in self.kb.characters["heroes"]].index(self.request["hero"])
        villain_rank = [v["id"] for v in self.kb.characters["villains"]].index(self.request["villain"])
        ending_rank = ["happy", "tragic", "twist", "open"].index(self.request["ending"])
        templates = t["templates_by_genre"][genre]
        ti = (hero_rank * 3 + villain_rank * 5 + ending_rank * 7) % len(templates)
        template = templates[ti]
        adjs = t["vocab"]["adjectives"]
        nouns = t["vocab"]["nouns"]
        ai = (hero_rank + villain_rank * 2 + ending_rank + ti) % len(adjs)
        ni = (hero_rank * 2 + villain_rank + ending_rank * 3 + ti) % len(nouns)
        return template.replace("{adj}", adjs[ai]).replace("{noun}", nouns[ni])

    # ------------------------------------------------------------------
    # final story + per-scene explanations
    def final_story(self) -> Dict:
        best = next(c for c in self.candidates if c.index == self.selected)
        n = self.kb.num_scenes
        # replay the rule engine scene by scene for honest per-scene explanations
        facts = {"time_started"}
        scenes = []
        evaluator = HeuristicEvaluator(self.kb.events, n)
        contrib = self.evaluations[self.selected]["scene_contributions"]
        for s in range(1, n + 1):
            ev_id = best.assignment[s]
            ev = self.kb.events[ev_id]
            # assert facts provided by every placed event so far, then chain rules
            for prev_id in (best.assignment[x] for x in range(1, s + 1)):
                facts.update(self.kb.events[prev_id].get("provides_facts", []))
            facts, firings = self.rule_engine.advance(facts, [best.assignment[x] for x in range(1, s + 1)],
                                                      trigger=f"scene {s}: {ev['label']}")
            chars = []
            for role in ev.get("character_focus", []):
                member = self.instant["cast"].get(role)
                if member:
                    chars.append(member["name"])
            scenes.append({
                "scene": s,
                "event_id": ev_id,
                "label": ev["label"],
                "phase": ev["phase"],
                "purpose": ev["purpose"],
                "characters": chars,
                "conflict_delta": ev["conflict_delta"],
                "provides_facts": ev.get("provides_facts", []),
                "rules_fired": [f.to_dict() for f in firings],
                "why_selected": self._scene_why(best, s, ev, firings),
                "score_contribution": contrib.get(s, 0),
            })
        # constraint status for the final story
        final_checks = [
            {"id": c.id, "status": status, "reason": reason, "description": c.description,
             "source": c.source}
            for c, status, reason in self.csp.check_constraints(best.assignment, final=True)
        ]
        return {
            "title": self.title,
            "genre": self.request["genre"],
            "goal": self.instant["goal"]["label"] if self.instant.get("goal") else "",
            "hero": self.instant["hero"]["name"],
            "villain": self.instant["villain"]["name"],
            "candidate_label": best.label,
            "score": best.score,
            "scenes": scenes,
            "constraint_checks": final_checks,
        }

    def _scene_why(self, best: Candidate, s: int, ev: Dict, firings) -> str:
        prev = best.assignment.get(s - 1)
        nxt = best.assignment.get(s + 1)
        parts = []
        if ev.get("requires_facts"):
            parts.append(f"Its prerequisites ({', '.join(ev['requires_facts'])}) were established by the preceding scenes.")
        else:
            parts.append("It has no prerequisites, so it can open the story.")
        if firings:
            rules = ", ".join(sorted({f.rule_id for f in firings}))
            newf = sorted({fact for f in firings for fact in f.new_facts})
            parts.append(f"Placing it fired rule(s) {rules}, deriving {', '.join(newf)}.")
        elif ev.get("provides_facts"):
            parts.append(f"It asserts {', '.join(ev['provides_facts'])} for later scenes.")
        parts.append(f"The placement passed all {len(self.csp.constraints)} constraint checks (forward checking included).")
        text = " ".join(parts)
        if prev and nxt:
            text += f" Previous state: scene {s-1} ({self.kb.events[prev]['label']}); next state: scene {s+1} ({self.kb.events[nxt]['label']})."
        return text

    # ------------------------------------------------------------------
    # Stage 6: AI decision report
    def report(self) -> Dict:
        stats = self.search.stats
        best = next(c for c in self.candidates if c.index == self.selected)
        evals = self.evaluations
        comparison = self.comparison_table()
        return {
            "problem": {
                "request": self.request,
                "statement": (f"Produce a {self.request['genre']} movie starring a "
                              f"{self.instant['hero']['name']} whose goal is "
                              f"'{self.instant['goal']['label'] if self.instant.get('goal') else 'the producer goal'}', "
                              f"opposed by {self.instant['villain']['name']}, ending in a "
                              f"{self.request['ending']} resolution, across {self.kb.num_scenes} scenes."),
                "variables": self.kb.num_scenes,
                "domain_sizes": {s: len(self.csp.initial_domains[s]) for s in range(1, self.kb.num_scenes + 1)},
            },
            "constraints": [
                {"id": c.id, "description": c.description, "source": c.source, "formal": c.formal}
                for c in self.csp.constraints
            ],
            "search": {
                "algorithm": "Backtracking search with MRV value ordering, LCV ordering, and forward checking"
                if hasattr(self.search, "max_candidates") else str(type(self.search).__name__),
                **stats.to_dict(),
            },
            "backtracking": {
                "count": stats.backtracks,
                "explanation": "Each backtrack abandons a decision point whose remaining options cannot "
                               "produce a valid story, and returns to the previous scene to try an alternative.",
            },
            "candidates": comparison,
            "evaluation": {
                "components": {c: m for c, m in [
                    ("Story Structure", 20), ("Conflict Progression", 20),
                    ("Character Development", 15), ("Required Events", 15),
                    ("Twist Quality", 15), ("Ending Consistency", 15)]},
                "per_candidate": {
                    c.label: {"score": evals[c.index]["total"],
                              "breakdown": evals[c.index]["breakdown"]}
                    for c in self.candidates
                },
            },
            "final_decision": {
                "selected": best.label,
                "score": best.score,
                "reason": self._selection_reason(best),
                "title": self.title,
            },
        }

    # ------------------------------------------------------------------
    def comparison_table(self) -> List[Dict]:
        rows = []
        for c in sorted(self.candidates, key=lambda c: c.index):
            rows.append({
                "label": c.label,
                "index": c.index,
                "valid": True,
                "backtracks_charged": c.backtracks_charged,
                "score": self.evaluations[c.index]["total"],
                "selected": c.index == self.selected,
                "scenes": [self.kb.events[c.assignment[s]]["label"] for s in range(1, self.kb.num_scenes + 1)],
            })
        return rows

    # ------------------------------------------------------------------
    # full pipeline
    def run(self, algorithm: str = "backtracking") -> Dict:
        self.build_problem()
        self._emit_fn("KB_BUILT", {"cast": list(self.instant["cast"].keys()),
                                   "num_rules": len(self.kb.rules),
                                   "num_constraints": len(self.csp.constraints)})
        self._emit_fn("ANALYSIS_COMPLETE", {"analysis": self.analyze()})
        self.run_search(algorithm)
        if not self.candidates:
            self._emit_fn("SEARCH_EXHAUSTED", {
                "message": "No valid storyline exists under these constraints. "
                           "The producer must relax at least one constraint."})
            return {"status": "unsatisfiable",
                    "stats": self.search.stats.to_dict(),
                    "nodes": self.search.nodes}
        self.evaluate()
        self._emit_fn("HEURISTIC_EVALUATION_STARTED", {"num_candidates": len(self.candidates)})
        self.select()
        story = self.final_story()
        rep = self.report()
        self._emit_fn("FINAL_STORY_GENERATED", {"title": story["title"], "score": story["score"]})
        return {
            "status": "ok",
            "analysis": self.analyze(),
            "knowledge": self.kb.global_kb(),
            "instantiation": {"cast": self.instant["cast"], "traits": self.instant["traits"]},
            "csp": self.csp_view(),
            "search": {
                "algorithm": algorithm,
                "stats": self.search.stats.to_dict(),
                "nodes": self.search.nodes,
                "candidates": [
                    {"index": c.index, "label": c.label, "assignment": c.assignment,
                     "backtracks_charged": c.backtracks_charged, "score": c.score}
                    for c in self.candidates
                ],
            },
            "evaluation": {
                c.label: {"score": self.evaluations[c.index]["total"],
                          "breakdown": self.evaluations[c.index]["breakdown"],
                          "scene_contributions": self.evaluations[c.index]["scene_contributions"]}
                for c in self.candidates
            },
            "comparison": self.comparison_table(),
            "selected": self.selected,
            "selection_reason": self._selection_reason(
                next(c for c in self.candidates if c.index == self.selected)),
            "final_story": story,
            "report": rep,
        }
