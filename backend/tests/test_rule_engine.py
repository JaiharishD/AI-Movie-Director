"""Tests: rule engine forward chaining and rule-gated event availability."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from backend.ai.knowledge_base import KnowledgeBase  # noqa: E402
from backend.ai.rule_engine import RuleEngine  # noqa: E402
from backend.tests.helpers import BASE_REQUEST  # noqa: E402


def make_engine():
    kb = KnowledgeBase()
    inst = kb.instantiate(dict(BASE_REQUEST))
    return kb, RuleEngine(kb.rules, inst["traits"])


def test_investigation_rule_fires():
    kb, engine = make_engine()
    facts = {"time_started", "case_opened", "hero_established"}
    facts, firings = engine.advance(facts, [], "")
    assert "investigation_enabled" in facts
    assert any(f.rule_id == "R01" for f in firings)


def test_evidence_enables_reveal_via_R04():
    kb, engine = make_engine()
    facts = {"time_started", "evidence_available"}
    facts, firings = engine.advance(facts, [], "")
    assert "reveal_enabled" in facts
    assert any(f.rule_id == "R04" for f in firings)


def test_betrayal_fires_R08_chain():
    kb, engine = make_engine()
    facts = {"time_started", "trust_broken"}
    facts, firings = engine.advance(facts, [], "")
    assert "hero_pressured" in facts
    assert "secret_known" in facts


def test_confrontation_needs_villain_known():
    kb, engine = make_engine()
    facts = {"time_started", "villain_known"}
    facts, _ = engine.advance(facts, [], "")
    assert "confrontation_enabled" in facts


def test_ending_needs_conflict_resolved():
    kb, engine = make_engine()
    facts = {"time_started", "conflict_resolved"}
    facts, _ = engine.advance(facts, [], "")
    assert "ending_enabled" in facts


def test_trait_conditional_rule_villain_organization():
    kb, engine = make_engine()  # villain_organization in BASE_REQUEST
    facts = {"time_started", "stakes_raised"}
    facts, firings = engine.advance(facts, [], "")
    assert "suspicion_raised" in facts
    assert any(f.rule_id == "R11" for f in firings)


def test_trait_conditional_rule_blocked_for_wrong_villain():
    kb = KnowledgeBase()
    inst = kb.instantiate({"genre": "mystery", "hero": "detective", "villain": "villain_criminal",
                           "ending": "twist", "complexity": "medium", "constraints": []})
    engine = RuleEngine(kb.rules, inst["traits"])
    facts = {"time_started", "stakes_raised"}
    facts, firings = engine.advance(facts, [], "")
    assert not any(f.rule_id == "R11" for f in firings)


def test_villain_reveal_blocked_without_prerequisites():
    kb, engine = make_engine()
    assert not engine.event_available(kb.events["villain_reveal"], {"time_started"})
    assert not engine.event_available(kb.events["villain_reveal"], {"time_started", "case_opened"})


def test_villain_reveal_available_after_evidence():
    kb, engine = make_engine()
    facts = {"time_started", "evidence_available"}
    facts, _ = engine.advance(facts, [], "")
    assert engine.event_available(kb.events["villain_reveal"], facts)


def test_final_confrontation_requires_villain_known():
    kb, engine = make_engine()
    # raw prerequisite fact is confrontation_enabled (derived by R09)
    assert not engine.event_available(kb.events["final_confrontation"], {"time_started", "reveal_enabled"})
    # advancing the engine with villain_known fires R09 -> confrontation_enabled
    facts = {"time_started", "villain_known"}
    facts, _ = engine.advance(facts, [], "")
    assert engine.event_available(kb.events["final_confrontation"], facts)


def test_forward_chaining_multi_step():
    kb, engine = make_engine()
    facts = {"time_started", "case_opened", "hero_established"}
    facts, _ = engine.advance(facts, [], "")
    assert "investigation_enabled" in facts
    # place investigation -> leads_pursued -> R02 fires
    facts.add("leads_pursued")
    facts, _ = engine.advance(facts, [], "")
    assert "discovery_enabled" in facts
