"""Tests: backtracking search - validity, backtracking, determinism, caps."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from backend.ai.backtracking import BacktrackingSearch  # noqa: E402
from backend.tests.helpers import BASE_REQUEST, make_director  # noqa: E402


def build_search(request=None, **kwargs):
    d = make_director(request)
    d.build_problem()
    search = BacktrackingSearch(d.csp, lambda t, data: None, **kwargs)
    return d, search


def test_finds_valid_candidates():
    d, search = build_search()
    cands = search.run()
    assert len(cands) >= 1
    for c in cands:
        ok, _ = d.csp.is_consistent(c.assignment, final=True)
        assert ok, f"candidate {c.label} failed final constraint check"


def test_backtracking_occurs():
    d, search = build_search()
    search.run()
    assert search.stats.backtracks > 0, "the search must demonstrate real backtracking"
    assert search.stats.states_rejected > 0


def test_candidates_are_distinct():
    d, search = build_search()
    cands = search.run()
    seen = set()
    for c in cands:
        key = tuple(sorted(c.assignment.items()))
        assert key not in seen
        seen.add(key)


def test_deterministic_across_runs():
    d1, s1 = build_search()
    c1 = s1.run()
    d2, s2 = build_search()
    c2 = s2.run()
    assert [tuple(sorted(c.assignment.items())) for c in c1] == \
           [tuple(sorted(c.assignment.items())) for c in c2]
    assert s1.stats.states_generated == s2.stats.states_generated
    assert s1.stats.backtracks == s2.stats.backtracks


def test_max_candidates_cap():
    d, search = build_search(max_candidates=2)
    cands = search.run()
    assert len(cands) <= 2


def test_node_budget_cap_stops_search():
    d, search = build_search(max_nodes=50, max_candidates=100)
    search.run()
    assert search.stats.states_generated <= 50
    assert not search.stats.search_completed_normally


def test_every_assigned_scene_unique():
    d, search = build_search()
    cands = search.run()
    for c in cands:
        values = list(c.assignment.values())
        assert len(values) == len(set(values))
        assert len(values) == d.kb.num_scenes


def test_rejected_nodes_have_reason_and_constraint():
    d, search = build_search()
    search.run()
    rejected = [n for n in search.nodes.values() if n["status"] == "rejected"]
    assert rejected, "expected the search to reject at least one state"
    for n in rejected:
        assert n["reason"], "rejection reason must be recorded"
        assert n["constraint_id"], "violated constraint id must be recorded"
