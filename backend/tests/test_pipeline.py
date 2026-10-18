"""Tests: full pipeline, event emission, report integrity, comparison modes."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from backend.ai.knowledge_base import KnowledgeBase  # noqa: E402
from backend.ai.movie_director import MovieDirector  # noqa: E402
from backend.ai.search import BFSSearch, DFSSearch  # noqa: E402
from backend.ai.csp import StoryCSP  # noqa: E402
from backend.ai.rule_engine import RuleEngine  # noqa: E402
from backend.models.constraint import Constraint  # noqa: E402
from backend.tests.helpers import BASE_REQUEST, make_director  # noqa: E402


def test_pipeline_produces_final_story():
    d, result = run_pipeline_ok()
    assert result["final_story"]["title"]
    assert len(result["final_story"]["scenes"]) == 10
    assert result["final_story"]["score"] == max(r["score"] for r in result["comparison"])


def run_pipeline_ok(request=None):
    d = make_director(request)
    result = d.run("backtracking")
    assert result["status"] == "ok", f"pipeline failed: {result.get('stats')}"
    return d, result


def test_all_six_event_categories_emitted():
    events = []
    d = make_director(BASE_REQUEST, emitter=lambda t, data: events.append(t))
    d.run("backtracking")
    for etype in ["SEARCH_STARTED", "STATE_CREATED", "CONSTRAINT_PASSED", "CONSTRAINT_FAILED",
                  "BACKTRACK_STARTED", "CANDIDATE_COMPLETED", "SCORE_CALCULATED",
                  "CANDIDATE_SELECTED", "FINAL_STORY_GENERATED"]:
        assert etype in events, f"missing emitted event: {etype}"


def test_event_counts_match_stats():
    events = []
    d = make_director(BASE_REQUEST, emitter=lambda t, data: events.append((t, data)))
    result = d.run("backtracking")
    stats = result["search"]["stats"]
    rejected_events = sum(1 for t, _ in events if t == "CONSTRAINT_FAILED")
    candidates_events = sum(1 for t, _ in events if t == "CANDIDATE_COMPLETED")
    backtrack_events = sum(1 for t, _ in events if t == "BACKTRACK_STARTED")
    dead_ends = sum(1 for n in result["search"]["nodes"].values() if n["status"] == "dead_end")
    assert candidates_events == stats["valid_candidates"] == len(result["comparison"])
    # states_rejected = constraint-failed states + forward-check dead ends
    assert rejected_events + dead_ends == stats["states_rejected"]
    # every dead end announces a backtrack
    assert backtrack_events >= dead_ends
    assert backtrack_events <= stats["backtracks"] + 1


def test_report_contains_real_statistics():
    d, result = run_pipeline_ok()
    rep = result["report"]
    assert rep["search"]["states_generated"] > 0
    assert rep["search"]["states_generated"] == rep["search"]["states_evaluated"] + \
        max(0, rep["search"]["states_generated"] - rep["search"]["states_evaluated"])
    assert rep["backtracking"]["count"] == rep["search"]["backtracks"]
    assert len(rep["constraints"]) == len(result["csp"]["constraints"])
    assert rep["final_decision"]["selected"] == result["final_story"]["candidate_label"]


def test_every_final_constraint_check_passes():
    d, result = run_pipeline_ok()
    for check in result["final_story"]["constraint_checks"]:
        assert check["status"] == "pass", f"{check['id']} failed on the final story"


def test_scene_explanations_reference_real_rules():
    d, result = run_pipeline_ok()
    for scene in result["final_story"]["scenes"]:
        assert scene["why_selected"], "each scene needs an explanation"
        assert scene["characters"], "each scene needs characters"
        for firing in scene["rules_fired"]:
            assert firing["rule_id"].startswith("R")


def test_unsatisfiable_request_detected():
    # Ask for an impossible combination: ending 'tragic' while hero must survive.
    req = dict(BASE_REQUEST)
    req["ending"] = "tragic"
    req["constraints"] = ["hero_must_survive"]
    d = make_director(req)
    result = d.run("backtracking")
    assert result["status"] == "unsatisfiable"
    assert result["stats"]["valid_candidates"] == 0


def test_constraint_ids_are_sequential_c_numbers():
    d, result = run_pipeline_ok()
    ids = [c["id"] for c in result["csp"]["constraints"]]
    assert ids[0] == "C1"
    assert ids == [f"C{i+1}" for i in range(len(ids))]


def test_determinism_same_request_same_result():
    _, r1 = run_pipeline_ok()
    _, r2 = run_pipeline_ok()
    assert r1["final_story"]["scenes"] == r2["final_story"]["scenes"]
    assert r1["final_story"]["title"] == r2["final_story"]["title"]
    assert r1["search"]["stats"]["states_generated"] == r2["search"]["stats"]["states_generated"]


def test_comparison_mode_bfs_dfs_explore_same_space():
    d = make_director()
    d.build_problem()
    kb = KnowledgeBase()
    counts = {}
    for cls in (BFSSearch, DFSSearch):
        engine = RuleEngine(kb.rules, d.instant["traits"])
        csp = StoryCSP(d.instant["constraints"], kb.events, kb.event_order, kb.num_scenes, engine)
        s = cls(csp, lambda t, data: None, max_nodes=60000, max_candidates=1)
        s.run()
        counts[cls.__name__] = s.stats.states_generated
        assert s.stats.states_generated > 0
    # uninformed searches must do at least as much work as the informed one
    d.run("backtracking")
    informed = d.search.stats.states_generated
    assert counts["BFSSearch"] >= informed
    assert counts["DFSSearch"] >= informed


def test_meta_and_kb_endpoints_shape():
    kb = KnowledgeBase()
    meta = kb.meta()
    assert meta["num_scenes"] == 10
    assert len(meta["genres"]) == 7
    assert len(meta["constraint_options"]) >= 10
    gkb = kb.global_kb()
    assert len(gkb["rules"]) == 15
    assert len(gkb["events"]) == 18


def test_constraint_object_roundtrip():
    c = Constraint(id="C1", ctype="min_scene", params={"event": "villain_reveal", "min": 5},
                   description="d", formal="f", beginner="b", source="structural")
    d = c.to_dict()
    c2 = Constraint.from_dict(d)
    assert c2.id == c.id and c2.params == c.params and c2.ctype == c.ctype
