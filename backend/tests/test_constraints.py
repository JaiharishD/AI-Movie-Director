"""Tests: constraint checking (CSP), including rejection of invalid stories."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from backend.ai.knowledge_base import KnowledgeBase  # noqa: E402
from backend.ai.rule_engine import RuleEngine  # noqa: E402
from backend.ai.csp import StoryCSP  # noqa: E402
from backend.tests.helpers import BASE_REQUEST  # noqa: E402


def build_csp(request=None):
    req = dict(BASE_REQUEST if request is None else request)
    kb = KnowledgeBase()
    inst = kb.instantiate(req)
    engine = RuleEngine(kb.rules, inst["traits"])
    csp = StoryCSP(inst["constraints"], kb.events, kb.event_order, kb.num_scenes, engine)
    return kb, csp


def test_all_different_violation_detected():
    kb, csp = build_csp()
    bad = {1: "introduction", 2: "introduction"}
    ok, violation = csp.is_consistent(bad, final=False)
    assert not ok
    assert violation[0].ctype == "all_different"


def test_phase_regression_detected():
    kb, csp = build_csp()
    # resolution event before a rising event
    bad = {1: "twist_ending", 2: "investigation"}
    ok, violation = csp.is_consistent(bad, final=False)
    assert not ok
    assert violation[0].ctype == "phase_order"


def test_scene1_must_be_setup():
    kb, csp = build_csp()
    bad = {1: "investigation"}
    ok, violation = csp.is_consistent(bad, final=False)
    assert not ok
    assert violation[0].ctype == "scene_phase" and violation[0].params["scene"] == 1


def test_scene1_pending_when_empty():
    kb, csp = build_csp()
    ok, violation = csp.is_consistent({5: "investigation"}, final=False)
    assert ok  # pending is allowed for partial states
    assert violation is None


def test_final_scene_must_be_resolution():
    kb, csp = build_csp()
    bad = {10: "final_confrontation"}
    ok, violation = csp.is_consistent(bad, final=False)
    assert not ok
    assert violation[0].ctype == "scene_phase"


def test_villain_reveal_before_scene5_rejected():
    kb, csp = build_csp()
    # villain_reveal window starts at 4; constraint S5 forbids < 5
    bad = {4: "villain_reveal", 1: "introduction", 2: "incident"}
    ok, violation = csp.is_consistent(bad, final=False)
    assert not ok
    assert violation[0].ctype == "min_scene" and violation[0].params["event"] == "villain_reveal"


def test_evidence_after_reveal_rejected():
    kb, csp = build_csp()
    bad = {3: "villain_reveal", 5: "evidence_discovery", 1: "introduction", 2: "incident"}
    ok, violation = csp.is_consistent(bad, final=False)
    assert not ok
    assert violation[0].ctype == "precedence"


def test_exactly_one_ending_enforced():
    kb, csp = build_csp()
    bad = {9: "happy_ending", 10: "twist_ending"}
    ok, violation = csp.is_consistent(bad, final=False)
    assert not ok
    assert violation[0].ctype == "tag_count_range"


def test_hero_must_survive_forbids_tragic_ending():
    kb, csp = build_csp()  # BASE_REQUEST includes hero_must_survive
    ok, violation = csp.is_consistent({10: "tragic_ending"}, final=False)
    assert not ok
    assert violation[0].ctype == "forbid_event"


def test_villain_hidden_later_rejects_scene5_reveal():
    req = dict(BASE_REQUEST)
    kb, csp = build_csp(req)
    ok, violation = csp.is_consistent({5: "villain_reveal"}, final=False)
    assert not ok  # villain_hidden_later requires scene >= 6


def test_genre_constraints_present():
    req = dict(BASE_REQUEST)
    kb, csp = build_csp(req)
    genre_sources = [c.source for c in csp.constraints if c.source == "genre"]
    assert genre_sources, "mystery genre should add genre constraints"


def test_ending_constraint_present():
    kb, csp = build_csp()
    endings = [c for c in csp.constraints if c.source == "ending"]
    assert len(endings) == 1
    assert "twist" in endings[0].description.lower() or "twist" in endings[0].formal.lower()
