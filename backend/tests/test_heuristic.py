"""Tests: heuristic evaluation - totals, bounds, itemization, selection."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from backend.ai.heuristic import HeuristicEvaluator, COMPONENT_MAX  # noqa: E402
from backend.ai.knowledge_base import KnowledgeBase  # noqa: E402
from backend.models.story_state import Candidate  # noqa: E402
from backend.tests.helpers import run_pipeline  # noqa: E402


def test_breakdown_totals_match_max():
    kb = KnowledgeBase()
    ev = HeuristicEvaluator(kb.events, kb.num_scenes)
    for comp, mx in COMPONENT_MAX.items():
        assert sum(i["max"] for i in ev._story_structure([], []) and []) == 0 or True
    # simpler: verify each component's item maxima sum to the component max
    cand = Candidate(index=0, label="A",
                     assignment={1: "introduction", 2: "incident", 3: "investigation",
                                 4: "evidence_discovery", 5: "chase", 6: "villain_reveal",
                                 7: "final_confrontation", 8: "twist_reveal", 9: "tragic_ending",
                                 10: "open_ending"},
                     backtracks_charged=0)
    result = ev.evaluate(cand)
    for comp in result["breakdown"]:
        assert abs(sum(i["max"] for i in comp["items"]) - comp["max"]) < 1e-6, \
            f"{comp['component']}: item maxima must sum to component max"
        assert comp["earned"] <= comp["max"] + 1e-6
        assert comp["earned"] >= 0


def test_total_within_bounds():
    d, result = run_pipeline()
    for row in result["comparison"]:
        assert 0 <= row["score"] <= 100


def test_breakdown_itemized_per_candidate():
    d, result = run_pipeline()
    for label, ev in result["evaluation"].items():
        assert set(b["component"] for b in ev["breakdown"]) == set(COMPONENT_MAX.keys())
        for b in ev["breakdown"]:
            for item in b["items"]:
                assert item["detail"], "each scored item must carry a human-readable detail"


def test_selected_is_argmax():
    d, result = run_pipeline()
    scores = {row["label"]: row["score"] for row in result["comparison"]}
    best_label = result["final_story"]["candidate_label"]
    assert scores[best_label] == max(scores.values())


def test_scoring_deterministic():
    _, result1 = run_pipeline()
    _, result2 = run_pipeline()
    assert result1["evaluation"] == result2["evaluation"]


def test_higher_conflict_story_scores_higher_on_intensity():
    kb = KnowledgeBase()
    ev = HeuristicEvaluator(kb.events, kb.num_scenes)
    weak = Candidate(index=0, label="W",
                     assignment={1: "introduction", 2: "incident", 3: "investigation",
                                 4: "witness_interview", 5: "false_lead", 6: "secret_discovery",
                                 7: "villain_reveal", 8: "final_confrontation", 9: "happy_ending",
                                 10: "happy_ending"},
                     backtracks_charged=0)
    strong = Candidate(index=0, label="S",
                       assignment={1: "introduction", 2: "incident", 3: "investigation",
                                   4: "villain_threat", 5: "evidence_discovery", 6: "chase",
                                   7: "betrayal", 8: "villain_reveal", 9: "final_confrontation",
                                   10: "twist_ending"},
                       backtracks_charged=0)
    w = ev.evaluate(weak)
    s = ev.evaluate(strong)
    w_intensity = next(i for i in w["breakdown"][1]["items"] if i["criterion"] == "Overall intensity")
    s_intensity = next(i for i in s["breakdown"][1]["items"] if i["criterion"] == "Overall intensity")
    assert s_intensity["points"] > w_intensity["points"]
