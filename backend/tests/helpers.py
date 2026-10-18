"""Shared helpers for the AI Movie Director test suite."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from backend.ai.knowledge_base import KnowledgeBase  # noqa: E402
from backend.ai.movie_director import MovieDirector  # noqa: E402
from backend.ai.rule_engine import RuleEngine  # noqa: E402

BASE_REQUEST = {
    "genre": "mystery",
    "hero": "detective",
    "goal": "find_missing_person",
    "villain": "villain_organization",
    "ending": "twist",
    "complexity": "medium",
    "constraints": [
        "hero_must_survive",
        "include_chase",
        "include_betrayal",
        "include_discovery",
        "evidence_before_reveal",
        "villain_hidden_later",
    ],
    "algorithm": "backtracking",
}


def make_director(request=None, emitter=None):
    req = dict(BASE_REQUEST if request is None else request)
    return MovieDirector(req, emitter=emitter or (lambda t, data: None))


def run_pipeline(request=None):
    d = make_director(request)
    result = d.run(request.get("algorithm", "backtracking") if request else "backtracking")
    return d, result
