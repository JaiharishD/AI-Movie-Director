"""Rule Engine: forward-chaining production system (FOAI Unit IV).

The engine takes a set of known facts (asserted by placed story events) and
fires any rule whose conditions are satisfied. Fired rules assert new facts,
which may enable further rules - standard data-driven forward chaining.

The rule engine is load-bearing in two places:
1. StoryState evolution: after each event is placed, facts are derived.
2. CSP pruning: an event can only be placed in a scene if its required
   facts are already derivable from the events placed before it.
"""

from __future__ import annotations

from typing import Dict, List, Optional, Set, Tuple


class RuleFiring:
    __slots__ = ("rule_id", "statement", "beginner", "new_facts", "trigger")

    def __init__(self, rule_id: str, statement: str, beginner: str, new_facts: List[str], trigger: str):
        self.rule_id = rule_id
        self.statement = statement
        self.beginner = beginner
        self.new_facts = new_facts
        self.trigger = trigger

    def to_dict(self):
        return {
            "rule_id": self.rule_id,
            "statement": self.statement,
            "beginner": self.beginner,
            "new_facts": self.new_facts,
            "trigger": self.trigger,
        }


class RuleEngine:
    def __init__(self, rules: List[Dict], traits: Dict[str, str]):
        """rules: knowledge-base rule dicts; traits: {"hero": hero_id, "villain": villain_id}."""
        self.rules = sorted(rules, key=lambda r: r["id"])  # deterministic firing order
        self.traits = traits

    # ------------------------------------------------------------------
    def _conditions_met(self, rule: Dict, facts: Set[str], placed_events: Set[str]) -> bool:
        cond = rule.get("if", {})
        required_facts = cond.get("facts", [])
        if not all(f in facts for f in required_facts):
            return False
        trait_conds = cond.get("character_traits", {})
        for role, allowed in trait_conds.items():
            if self.traits.get(role) not in allowed:
                return False
        return True

    # ------------------------------------------------------------------
    def advance(
        self,
        facts: Set[str],
        placed_events: List[str],
        trigger: str = "",
        max_rounds: int = 8,
    ) -> Tuple[Set[str], List[RuleFiring]]:
        """Fire all applicable rules (to fixpoint) and return the new fact set.

        `trigger` describes what caused this advance (e.g. "scene 4: chase").
        Rules fire at most once per advance call; facts accumulate across calls.
        """
        working = set(facts)
        events = set(placed_events)
        firings: List[RuleFiring] = []
        fired_ids = set()

        for _ in range(max_rounds):  # fixpoint iteration
            fired_this_round = False
            for rule in self.rules:
                rid = rule["id"]
                if rid in fired_ids:
                    continue
                if not self._conditions_met(rule, working, events):
                    continue
                new = [f for f in rule.get("then", {}).get("assert_facts", []) if f not in working]
                working.update(new)
                fired_ids.add(rid)
                fired_this_round = True
                if new:
                    firings.append(
                        RuleFiring(
                            rule_id=rid,
                            statement=rule.get("statement", rid),
                            beginner=rule.get("beginner", ""),
                            new_facts=new,
                            trigger=trigger,
                        )
                    )
            if not fired_this_round:
                break

        return working, firings

    # ------------------------------------------------------------------
    def event_available(self, event: Dict, facts: Set[str]) -> bool:
        """An event is placeable only if all of its required facts hold.

        This is where Rule-Based Reasoning directly prunes the CSP domains:
        e.g. 'villain_reveal' is impossible until R04 or R05 has fired.
        """
        return all(f in facts for f in event.get("requires_facts", []))

    # ------------------------------------------------------------------
    def why_unavailable(self, event: Dict, facts: Set[str]) -> List[str]:
        return [f for f in event.get("requires_facts", []) if f not in facts]
