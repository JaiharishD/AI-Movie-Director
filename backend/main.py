"""AI Movie Director backend: FastAPI + Server-Sent Events.

Endpoints:
    GET  /api/meta                 - producer form options
    GET  /api/kb                   - the full knowledge base (page 4)
    POST /api/direct               - start a run; returns run_id
    GET  /api/run/{run_id}/events  - SSE stream of real algorithm events
    GET  /api/run/{run_id}         - final result payload
    POST /api/compare/{run_id}     - BFS/DFS comparison for a finished run
"""

from __future__ import annotations

import asyncio
import json
import queue
import threading
import time
import uuid
from typing import Dict, List

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from backend.ai.movie_director import MovieDirector

app = FastAPI(title="AI Movie Director - Classical AI Story Planner")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173",
                   "http://localhost:4173", "http://127.0.0.1:8000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class DirectRequest(BaseModel):
    genre: str
    hero: str
    goal: str = ""
    villain: str
    ending: str
    complexity: str = "medium"
    constraints: List[str] = Field(default_factory=list)
    algorithm: str = "backtracking"


class CompareRequest(BaseModel):
    algorithm: str  # "bfs" | "dfs"


# ---------------------------------------------------------------------
# run store
class Run:
    def __init__(self, request: DirectRequest):
        self.request = request
        self.director: MovieDirector | None = None
        self.result: dict | None = None
        self.error: str | None = None
        self.q: "queue.Queue" = queue.Queue()
        self.thread: threading.Thread | None = None
        self.finished = threading.Event()
        self.comparisons: Dict[str, dict] = {}

    def emit(self, etype: str, data: dict) -> None:
        self.q.put({"type": etype, "data": data})

    def work(self) -> None:
        try:
            d = MovieDirector(self.request.model_dump(), emitter=self.emit, pace_ms=0)
            self.director = d
            self.result = d.run(self.request.algorithm)
        except Exception as exc:  # surface the error to the client
            import traceback
            self.error = f"{exc.__class__.__name__}: {exc}"
            traceback.print_exc()
        finally:
            self.finished.set()
            self.q.put(None)  # sentinel: stream end


RUNS: Dict[str, Run] = {}


# ---------------------------------------------------------------------
@app.get("/api/meta")
def get_meta():
    from backend.ai.knowledge_base import KnowledgeBase
    return KnowledgeBase().meta()


@app.get("/api/kb")
def get_kb():
    from backend.ai.knowledge_base import KnowledgeBase
    kb = KnowledgeBase()
    return kb.global_kb()


@app.post("/api/direct")
def direct(req: DirectRequest):
    run_id = uuid.uuid4().hex[:12]
    run = Run(req)
    RUNS[run_id] = run
    run.thread = threading.Thread(target=run.work, daemon=True)
    run.thread.start()
    return {"run_id": run_id}


@app.get("/api/run/{run_id}/events")
async def run_events(run_id: str):
    from sse_starlette.sse import EventSourceResponse  # lazy import

    run = RUNS.get(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="Unknown run")

    async def gen():
        loop = asyncio.get_running_loop()
        seq = 0
        while True:
            try:
                item = await loop.run_in_executor(None, run.q.get, True, 0.5)
            except queue.Empty:
                if run.finished.is_set():
                    # drain any stragglers
                    try:
                        while True:
                            item = run.q.get_nowait()
                            if item is None:
                                yield {"event": "DONE", "data": "{}"}
                                return
                            seq += 1
                            yield {"event": item["type"], "data": json.dumps(item["data"])}
                    except queue.Empty:
                        yield {"event": "DONE", "data": "{}"}
                        return
                continue
            if item is None:
                yield {"event": "DONE", "data": "{}"}
                return
            seq += 1
            yield {"event": item["type"], "data": json.dumps({"seq": seq, "type": item["type"], "data": item["data"]})}

    return EventSourceResponse(gen())


@app.get("/api/run/{run_id}")
def get_run(run_id: str):
    run = RUNS.get(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="Unknown run")
    if run.error:
        raise HTTPException(status_code=500, detail=run.error)
    if not run.finished.is_set():
        return {"status": "running"}
    return {"status": "done", "result": run.result}


@app.post("/api/compare/{run_id}")
def compare(run_id: str, req: CompareRequest):
    run = RUNS.get(run_id)
    if run is None or run.result is None or run.result.get("status") != "ok":
        raise HTTPException(status_code=400, detail="Run not finished")
    if req.algorithm not in ("bfs", "dfs"):
        raise HTTPException(status_code=400, detail="algorithm must be 'bfs' or 'dfs'")

    from backend.ai.search import BFSSearch, DFSSearch
    from backend.ai.csp import StoryCSP
    from backend.ai.rule_engine import RuleEngine
    from backend.ai.knowledge_base import KnowledgeBase

    d = run.director
    kb = KnowledgeBase()
    results = {}
    for algo, cls in (("bfs", BFSSearch), ("dfs", DFSSearch)):
        engine = RuleEngine(kb.rules, d.instant["traits"])
        csp = StoryCSP(d.instant["constraints"], kb.events, kb.event_order, kb.num_scenes, engine)
        search = cls(csp, lambda t, data: None,
                     max_nodes=60000, max_candidates=1)
        t0 = time.perf_counter()
        cands = search.run()
        elapsed = time.perf_counter() - t0
        results[algo] = {
            "algorithm": cls.__name__,
            "states_generated": search.stats.states_generated,
            "states_evaluated": search.stats.states_evaluated,
            "states_rejected": search.stats.states_rejected,
            "valid_candidates": search.stats.valid_candidates,
            "max_depth": search.stats.max_depth,
            "elapsed_seconds": round(elapsed, 4),
            "first_candidate": [
                {"scene": s, "label": kb.events[cands[0].assignment[s]]["label"]}
                for s in sorted(cands[0].assignment)
            ] if cands else None,
        }

    mine = run.result["search"]["stats"]
    results["heuristic_backtracking"] = {
        "algorithm": "BacktrackingSearch (MRV + LCV + forward checking)",
        "states_generated": mine["states_generated"],
        "states_evaluated": mine["states_evaluated"],
        "states_rejected": mine["states_rejected"],
        "valid_candidates": mine["valid_candidates"],
        "max_depth": mine["max_depth"],
        "elapsed_seconds": mine["elapsed_seconds"],
    }
    run.comparisons[req.algorithm] = results
    return results
