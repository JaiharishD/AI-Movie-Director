import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useStore } from "../store";
import { playback, type PlaybackSnapshot } from "../playback";
import { setRunId as cacheSetRunId } from "../streamCache";
import { startRun } from "../api";
import Inspector from "./Inspector";
import SearchTree from "../components/SearchTree";
import type { SearchNode, StreamEvent } from "../types-extra";

const CONSTRAINT_SHORT: Record<string, string> = {
  RULES: "rule gate (prerequisites not yet derived)",
  FC: "forward-check dead end (no completion possible)",
};

function fmtTime(_seq: number, elapsedMs: number): string {
  const total = Math.floor(elapsedMs / 1000);
  const m = String(Math.floor(total / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return `${m}:${s}`;
}

type NodeStatus = "root" | "active" | "rejected" | "dead_end" | "candidate" | "exhausted";

interface SceneStep {
  scene: number;
  value: string;
  nodeId: number;
  status: NodeStatus;
  reason?: string;
  constraintId?: string | null;
}

export default function Room() {
  const {
    request, meta, setRunId, result, setResult, unsat, setUnsat,
    phase, setPhase, runNo, setPage,
  } = useStore();

  const [snap, dispatchSnap] = useReducer(
    (_: PlaybackSnapshot, s: PlaybackSnapshot) => s,
    null as unknown as PlaybackSnapshot,
    () => playback.snapshot()
  );
  useEffect(() => {
    const unsub = playback.subscribe(dispatchSnap);
    return () => { unsub(); };
  }, []);

  const [drawer, setDrawer] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const [briefTab, setBriefTab] = useState<"brief" | "constraints">("brief");
  const consoleRef = useRef<HTMLDivElement>(null);
  const consoleUserScrolledRef = useRef(false);
  const [isBackToSearch, setIsBackToSearch] = useState(false);

  const events = snap.events;
  const elapsed = events.length * 340;

  // ---------- derive live search state from REAL events ----------
  const view = useMemo(() => {
    const nodes = new Map<number, SearchNode>();
    const currentPath: SceneStep[] = [];
    const treeRows: { scene: number; nodes: SearchNode[] }[] = [];
    const byScene = new Map<number, SearchNode[]>();
    let constraints: { id: string; status: string }[] = [];
    let lastFail: { id: string; reason: string } | null = null;
    let lastBacktrack: { from: number; to: number; reason: string } | null = null;
    let lastBacktrackPath: number[] = [];
    let trying: string | null = null;
    let candidate: { label: string; assignment: Record<string, string> } | null = null;
    let candidates: { label: string; assignment: Record<string, string> }[] = [];
    let stats: Record<string, number> | null = null;
    let algorithm = "";
    let lastConstraintCheck: { passed: number; pending: number } | null = null;
    let heuristicRows: { label: string; score: number | null; components: { component: string; earned: number; max: number }[] }[] = [];
    let selected: { label: string; score: number; reason: string; title: string } | null = null;

    let candidateLeaves = new Map<string, number>();

    const statusOf = new Map<number, NodeStatus>();
    const failInfo = new Map<number, { id: string; reason: string }>();

    // Seed root state #0 so it is always present
    nodes.set(0, {
      id: 0,
      parent: null,
      scene: 0,
      value: "START",
      depth: 0,
      status: "root",
      reason: "",
      constraint_id: null,
      children: [],
      order: 0,
    });
    statusOf.set(0, "root");

    let activeNodeId: number = 0;

    for (const ev of events) {
      const d = ev.data ?? {};
      switch (ev.type) {
        case "SEARCH_STARTED":
          algorithm = d.algorithm ?? "";
          activeNodeId = 0;
          break;
        case "STATE_CREATED": {
          const n = d.node as SearchNode;
          nodes.set(n.id, n);
          statusOf.set(n.id, n.status === "active" ? "active" : n.status);
          if (d.constraints) constraints = d.constraints;
          byScene.set(n.scene, [...(byScene.get(n.scene) ?? []), n]);
          activeNodeId = n.id;
          break;
        }
        case "CONSTRAINT_FAILED": {
          const nid = d.node as number;
          statusOf.set(nid, "rejected");
          failInfo.set(nid, { id: d.constraint_id, reason: d.reason });
          lastFail = { id: d.constraint_id, reason: d.reason };
          activeNodeId = nid;
          break;
        }
        case "BACKTRACK_STARTED": {
          lastBacktrack = { from: d.from_node, to: d.to_node, reason: d.reason };
          // capture the path being abandoned so the UI can show the return
          let path: number[] = [];
          let cur = d.from_node;
          while (cur != null && nodes.has(cur)) {
            path.unshift(cur);
            cur = nodes.get(cur)?.parent ?? null;
          }
          lastBacktrackPath = path;
          // Live active search returns directly to the backtrack target node!
          if (d.to_node != null) activeNodeId = d.to_node;
          break;
        }
        case "BACKTRACK_COMPLETED":
          trying = d.trying;
          if (d.to_node != null) activeNodeId = d.to_node;
          break;
        case "CANDIDATE_COMPLETED": {
          const nid = d.node as number;
          statusOf.set(nid, "candidate");
          candidate = d.candidate;
          candidates = [...candidates, d.candidate];
          if (d.candidate?.label) {
            candidateLeaves.set(d.candidate.label, nid);
          }
          activeNodeId = nid;
          break;
        }
        case "CONSTRAINT_CHECK":
          lastConstraintCheck = { passed: d.passed, pending: d.pending };
          break;
        case "HEURISTIC_COMPONENT": {
          const lab = d.candidate.label as string;
          let row = heuristicRows.find((r) => r.label === lab);
          if (!row) {
            row = { label: lab, score: null, components: [] };
            heuristicRows.push(row);
          }
          row.components.push({ component: d.component, earned: d.earned, max: d.max });
          break;
        }
        case "SCORE_CALCULATED": {
          const row = heuristicRows.find((r) => r.label === d.candidate.label);
          if (row) row.score = d.score;
          break;
        }
        case "CANDIDATE_SELECTED":
          selected = d.candidate
            ? { label: d.candidate.label, score: d.candidate.score, reason: d.reason, title: d.title }
            : null;
          break;
        default:
          if (d.stats) stats = d.stats;
      }
    }

    // Build the true live current search path from activeNodeId back to root
    let curWalk: number | null = activeNodeId;
    while (curWalk != null && nodes.has(curWalk)) {
      const nodeObj: SearchNode = nodes.get(curWalk)!;
      currentPath.unshift({
        scene: nodeObj.scene,
        value: nodeObj.value || (nodeObj.id === 0 ? "START" : ""),
        nodeId: nodeObj.id,
        status: statusOf.get(nodeObj.id) ?? nodeObj.status,
      });
      curWalk = nodeObj.parent;
    }

    for (const scene of [...byScene.keys()].sort((a, b) => a - b)) {
      treeRows.push({ scene, nodes: byScene.get(scene)! });
    }

    // Trace EVERY candidate's path so all valid storylines (A, B, C, D) are highlighted!
    const allCandidateNodeIds = new Set<number>();
    const candidatePathMap = new Map<number, string>();

    for (const [label, leafId] of candidateLeaves) {
      let curId: number | null = leafId;
      while (curId != null && nodes.has(curId)) {
        allCandidateNodeIds.add(curId);
        if (!candidatePathMap.has(curId)) {
          candidatePathMap.set(curId, label);
        }
        curId = nodes.get(curId)?.parent ?? null;
      }
    }

    // final path = trace chosen candidate's entire node chain back to root (kept visible in gold)
    let finalPath: number[] = [];
    if (selected && candidateLeaves.has(selected.label)) {
      let curId: number | null = candidateLeaves.get(selected.label)!;
      while (curId != null && nodes.has(curId)) {
        finalPath.unshift(curId);
        const p: number | null = nodes.get(curId)?.parent ?? null;
        curId = p;
      }
    } else if (selected && candidate) {
      for (const [id, st] of statusOf) if (st === "candidate") finalPath.push(id);
    }

    return {
      nodes, statusOf, failInfo, currentPath, treeRows, constraints, lastFail,
      lastBacktrack, lastBacktrackPath, trying, candidate, candidates, stats, algorithm,
      lastConstraintCheck, heuristicRows, selected, finalPath,
      activeNodeId, candidateLeaves, allCandidateNodeIds, candidatePathMap,
    };
  }, [events]);

  // Handle scroll events on console: detect if user scrolled away from bottom
  const onConsoleScroll = () => {
    const el = consoleRef.current;
    if (!el) return;
    const isNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    consoleUserScrolledRef.current = !isNearBottom;
  };


  // Auto-scroll console: only scroll down if user hasn't scrolled up
  useEffect(() => {
    const el = consoleRef.current;
    if (el && !consoleUserScrolledRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [events.length]);


  // When playback reaches the end of the real event stream, switch to the
  // candidate evaluation view automatically.
  useEffect(() => {
    if (snap.state === "done" && result && phase === "directing" && events.length > 0) {
      if (isBackToSearch) return;
      const sawSearchStart = events.some((e) => e.type === "SEARCH_STARTED");
      if (sawSearchStart) setPhase("evaluating");
    }
  }, [snap.state, result, phase, events, isBackToSearch, setPhase]);

  // ---------- actions ----------
  const direct = async () => {
    try {
      setResult(null);
      const id = await startRun(request);
      cacheSetRunId(id);
      setRunId(id);
      setUnsat(false);
      setIsBackToSearch(false);
      consoleUserScrolledRef.current = false;
      setPhase("directing");
      playback.newRun(id);
    } catch (e: any) {
      setWhy(`Could not reach the backend: ${e.message}`);
    }
  };

  const onRewatch = () => {
    setIsBackToSearch(false);
    consoleUserScrolledRef.current = false;
    setPhase("directing");
    playback.rewind();
  };

  const onBackToSearch = () => {
    setIsBackToSearch(true);
    playback.pause();
    setPhase("directing");
  };

  const onStop = () => {
    playback.stop();
    setPhase(result || unsat ? "evaluating" : "brief");
  };

  const onReveal = () => {
    playback.jumpToEnd();
    setPhase("complete");
    setPage("final");
  };

  // ---------- derived flags ----------
  const showEval = !!result && (phase === "evaluating" || phase === "complete");
  const isRunning = snap.state === "playing" || snap.state === "capturing";

  const consoleLine = (ev: StreamEvent): [string, string, string?] => {
    const d = ev.data ?? {};
    switch (ev.type) {
      case "SEARCH_STARTED":
        return ["t-info", `DIRECTING — ${d.algorithm} over ${d.num_scenes} scenes, ${d.num_constraints} constraints`];
      case "STATE_CREATED":
        return ["t-dim", `scene ${d.node.scene}: place ${d.node.value}`];
      case "CONSTRAINT_CHECK":
        return ["t-dim", `checking constraints... ${d.passed} pass, ${d.pending} pending`];
      case "CONSTRAINT_PASSED":
        return ["t-pass", `✓ state #${d.node} consistent — forward checking pruned domains`];
      case "CONSTRAINT_FAILED":
        return ["t-fail", `✗ state #${d.node} rejected by ${d.constraint_id}`, d.reason];
      case "BACKTRACK_STARTED":
        return ["t-bt", `↶ BACKTRACK from #${d.from_node} to #${d.to_node}`, d.reason];
      case "BACKTRACK_COMPLETED":
        return ["t-bt", `trying alternative: ${d.trying}`];
      case "CANDIDATE_COMPLETED":
        return ["t-pass", `✦ VALID STORY FOUND — Candidate ${d.candidate.label} (backtracks charged: ${d.candidate.backtracks_charged})`];
      case "HEURISTIC_COMPONENT":
        return ["t-info", `scoring ${d.candidate.label}: ${d.component} ${d.earned}/${d.max}`];
      case "SCORE_CALCULATED":
        return ["t-info", `Candidate ${d.candidate.label} scored ${d.score}/100`];
      case "CANDIDATE_SELECTED":
        return ["t-pass", `★ SELECTED Candidate ${d.candidate.label} (${d.candidate.score}/100)`];
      case "SEARCH_COMPLETED":
        return ["t-info", `search complete — ${d.stats?.valid_candidates ?? "?"} valid candidates in ${d.stats?.elapsed_seconds?.toFixed?.(2) ?? "?"}s`];
      case "FINAL_STORY_GENERATED":
        return ["t-pass", `final movie generated: "${d.title}"`];
      case "SEARCH_EXHAUSTED":
        return ["t-fail", d.message];
      default:
        return ["t-dim", String(ev.type ?? "event").toLowerCase()];
    }
  };

  // ---------- brief panel data ----------
  // Project title is ONLY decided once the heuristic evaluation selects the final winning cut.
  // Before then (in brief or while directing/backtracking), it must remain blank.
  const isStoryDecided =
    (phase === "evaluating" || phase === "complete" || isBackToSearch) &&
    !unsat &&
    !!result?.final_story?.title;
  const projectTitle = isStoryDecided ? result!.final_story.title : "";

  return (
    <div>
      {/* ==================== TOP CONTROL BAR ==================== */}
      <div className="top-control-bar">
        <div className="tcb-section">
          <div className="tcb-label">PROJECT</div>
          <div className="tcb-value serif" style={{ minHeight: "1.25em" }}>
            {projectTitle}
          </div>
        </div>

        <div className="tcb-divider" />

        <div className="tcb-section">
          <div className="tcb-label">GENRE</div>
          <div className="tcb-value">{request.genre.toUpperCase()}</div>
        </div>

        <div className="tcb-divider" />

        <div className="tcb-section">
          <div className="tcb-label">AI STATUS</div>
          <div className="tcb-status">
            <span className={`status-dot ${unsat ? "fail" : phase === "directing" ? "active" : phase === "evaluating" ? "eval" : phase === "complete" ? "done" : "ready"}`} />
            <span className="tcb-status-text">
              {unsat ? "NO VALID STORY" : phase === "directing" ? "DIRECTING" : phase === "evaluating" ? "EVALUATED" : phase === "complete" ? "COMPLETE" : "READY"}
            </span>
          </div>
        </div>

        <div className="tcb-divider" />

        <div className="tcb-section">
          <div className="tcb-label">LOOP / RUN</div>
          <div className="tcb-value mono">#{String(runNo).padStart(2, "0")}</div>
        </div>

        <div className="tcb-spacer" />

        {/* Playback controls */}
        {phase !== "brief" && (
          <div className="tcb-controls">
            {isRunning ? (
              <button className="btn tcb-btn" onClick={() => playback.pause()}>
                <span className="tcb-icon">⏸</span> PAUSE
              </button>
            ) : snap.state === ("done" as any) ? (
              <button className="btn tcb-btn tcb-btn-done" onClick={onRewatch}>
                <span className="tcb-icon">↻</span> REWATCH
              </button>
            ) : (
              <button className="btn tcb-btn" onClick={() => playback.play()} disabled={snap.state === ("done" as any)}>
                <span className="tcb-icon">▶</span> PLAY
              </button>
            )}
            <button className="btn tcb-btn" onClick={() => { playback.pause(); playback.step(); }}>
              <span className="tcb-icon">⏭</span> STEP
            </button>
            <div className="tcb-speed">
              {[0.5, 1, 2].map((s) => (
                <button
                  key={s}
                  className={`btn tcb-btn tcb-speed-btn ${snap.speed === s ? "tcb-btn-active" : ""}`}
                  onClick={() => playback.setSpeed(s)}
                >
                  {s}x
                </button>
              ))}
            </div>
            <button className="btn tcb-btn tcb-btn-danger" onClick={onStop}>
              <span className="tcb-icon">■</span> STOP
            </button>
          </div>
        )}

        {/* Action button */}
        {phase === "brief" && (
          <button className="btn tcb-btn tcb-btn-primary" onClick={direct} disabled={!meta}>
            <span className="tcb-icon">▶</span> DIRECT MOVIE
          </button>
        )}

        {/* Inspector */}
        <button className="btn tcb-btn tcb-btn-ghost" onClick={() => setDrawer(true)}>
          TECHNICAL INSPECTOR
        </button>
      </div>

      {/* ==================== MAIN 3-PANEL LAYOUT ==================== */}
      <div className="control-room">

        {/* LEFT PANEL: Producer's Brief */}
        <div className="panel panel-brief">
          <div className="panel-header">
            <span className="panel-title-text">PRODUCER'S BRIEF</span>
            {phase === "brief" && (
              <button
                className="btn panel-edit-btn"
                onClick={() => setBriefTab(briefTab === "brief" ? "constraints" : "brief")}
              >
                EDIT
              </button>
            )}
          </div>

          {briefTab === "brief" || phase !== "brief" ? (
            <div className="brief-content">
              <div className="brief-row">
                <span className="brief-key">Genre</span>
                <span className="brief-val">{request.genre}</span>
              </div>
              <div className="brief-row">
                <span className="brief-key">Hero</span>
                <span className="brief-val">{meta?.heroes.find((h) => h.id === request.hero)?.label ?? request.hero}</span>
              </div>
              <div className="brief-row">
                <span className="brief-key">Goal</span>
                <span className="brief-val">{meta?.goals.find((g) => g.id === request.goal)?.label ?? request.goal}</span>
              </div>
              <div className="brief-row">
                <span className="brief-key">Villain</span>
                <span className="brief-val">{meta?.villains.find((v) => v.id === request.villain)?.label ?? request.villain}</span>
              </div>
              <div className="brief-row">
                <span className="brief-key">Ending</span>
                <span className="brief-val">{request.ending}</span>
              </div>
              <div className="brief-row">
                <span className="brief-key">Complexity</span>
                <span className="brief-val">{request.complexity}</span>
              </div>

              <div className="brief-required">
                <div className="brief-required-label">REQUIRED</div>
                {request.constraints.map((c) => (
                  <div key={c} className="brief-required-item">
                    <span className="brief-check ok">✓</span>
                    {c.replaceAll("_", " ")}
                  </div>
                ))}
                {result?.analysis.required_events.slice(0, 6).map((r) => (
                  <div key={r.constraint + r.id} className="brief-required-item brief-required-derived">
                    <span className="brief-check amber">▸</span>
                    {r.label}
                    <span className="brief-constraint-tag">({r.constraint})</span>
                  </div>
                ))}
              </div>


            </div>
          ) : (
            <BriefEditor />
          )}
        </div>

        {/* CENTER PANEL: Live Storyboard / Search */}
        <div className="panel panel-center">
          <div className="panel-header">
            <span className="panel-title-text">
              {showEval ? "CANDIDATE EVALUATION" : "LIVE STORYBOARD — STORY SEARCH"}
            </span>
            {result && (
              showEval ? (
                <button
                  className="btn panel-edit-btn"
                  onClick={onBackToSearch}
                >
                  ← BACK TO SEARCH
                </button>
              ) : isBackToSearch ? (
                <button
                  className="btn panel-edit-btn"
                  onClick={() => {
                    setIsBackToSearch(false);
                    setPhase("evaluating");
                  }}
                >
                  CANDIDATE EVALUATION →
                </button>
              ) : null
            )}
          </div>

          {unsat && (
            <div className="unsat-notice">
              <b className="bad">No valid storyline exists</b> under these constraints — the search
              exhausted the space. Relax a constraint and run again.
              <button
                className="btn"
                style={{ marginTop: 8 }}
                onClick={() => {
                  playback.stop();
                  setResult(null);
                  setIsBackToSearch(false);
                  setPhase("brief");
                }}
              >
                EDIT BRIEF
              </button>
            </div>
          )}

          {showEval && result ? (
            <CandidateEval />
          ) : (
            <SearchTree
              view={view}
              phase={phase}
            />
          )}

        </div>

        {/* RIGHT PANEL: AI Activity Console */}
        <div className="panel panel-console">
          <div className="panel-header">
            <span className="panel-title-text">AI ACTIVITY</span>
            <button className="btn panel-edit-btn" onClick={() => setWhy("backtracking")}>
              WHY?
            </button>
          </div>

          <div className="console" ref={consoleRef} onScroll={onConsoleScroll}>
            {events.length === 0 && <div className="console-empty">— waiting for the AI director —</div>}
            {events.map((ev) => {
              const [cls, text, reason] = consoleLine(ev);
              return (
                <div key={ev.seq ?? ev.type} className={`console-line ${cls}`}>
                  <span className="console-ts">{fmtTime(ev.seq, elapsed)}</span>
                  {text}
                  {reason && <span className="console-reason">↳ {reason}</span>}
                </div>
              );
            })}
          </div>

          {/* Constraint tracker */}
          <div className="constraint-tracker">
            <div className="panel-title-text" style={{ marginTop: 12 }}>CONSTRAINTS</div>
            <div className="ctrack">
              {view.constraints.map((c) => {
                const fail = view.lastFail?.id === c.id && c.status !== "pass";
                const cls = fail ? "crow fail flash" : c.status === "pass" ? "crow pass" : "crow pending";
                const mark = fail ? "✗" : c.status === "pass" ? "✓" : "—";
                return (
                  <div key={c.id} className={cls}>
                    <span className="cid">{c.id}</span>
                    <span className="cdesc">{constraintLabel(c.id, result)}</span>
                    <span className="cmark">{mark}</span>
                  </div>
                );
              })}
            </div>
          </div>

          {view.lastFail && (
            <div className="fail-notice">
              <b className="bad">CONSTRAINT {view.lastFail.id} FAILED</b> → BACKTRACK
              <div className="fail-reason">{view.lastFail.reason}</div>
            </div>
          )}

        </div>
      </div>

      {/* ==================== BOTTOM STATUS BAR ==================== */}
      <div className="status-bar">
        <div className="status-cell">
          <div className="status-key">Algorithm</div>
          <div className="status-val">
            {view.algorithm ? view.algorithm.split(" ")[0].toUpperCase() + " SEARCH" : "—"}
          </div>
        </div>
        <div className="status-cell">
          <div className="status-key">State</div>
          <div className="status-val">{view.currentPath.length ? `Scene ${view.currentPath.length}/10` : "—"}</div>
        </div>
        <div className="status-cell">
          <div className="status-key">States Explored</div>
          <div className="status-val mono">{view.stats?.states_generated ?? 0}</div>
        </div>
        <div className="status-cell">
          <div className="status-key">Rejected</div>
          <div className="status-val status-fail">{view.stats?.states_rejected ?? 0}</div>
        </div>
        <div className="status-cell">
          <div className="status-key">Backtracks</div>
          <div className="status-val status-amber">{view.stats?.backtracks ?? 0}</div>
        </div>
        <div className="status-cell">
          <div className="status-key">Valid Candidates</div>
          <div className="status-val status-ok">{view.candidates.length}</div>
        </div>
      </div>

      {/* ==================== OVERLAYS ==================== */}
      {drawer && <Inspector onClose={() => setDrawer(false)} />}
      {why && <WhyModal topic={why} onClose={() => setWhy(null)} />}
    </div>
  );

  // ---------- local sub-components (closures over state) ----------



  function CandidateEval() {
    const [open, setOpen] = useState<string | null>(null);
    const rows = view.heuristicRows;
    const best = view.selected;
    return (
      <div>
        {rows.map((r) => {
          const isSel = best?.label === r.label;
          return (
            <div key={r.label}>
              <button
                className={`cand-row ${isSel ? "cand-row-selected" : ""}`}
                onClick={() => setOpen(open === r.label ? null : r.label)}
              >
                <span className="cand-lab">{r.label}</span>
                <span className="cand-bar">
                  <div style={{ width: `${r.score ?? 0}%` }} />
                </span>
                <span className="cand-sc">
                  {r.score != null ? `${r.score}/100` : "scoring…"}
                </span>
                {isSel && <span className="pill amber">SELECTED</span>}
              </button>
              {open === r.label && r.score != null && (
                <div className="cand-detail">
                  {r.components.map((c) => (
                    <div key={c.component} className="cand-detail-row">
                      <span className="cand-detail-name muted">{c.component}</span>
                      <span className="cand-detail-score mono">+{c.earned} / {c.max}</span>
                    </div>
                  ))}
                  <div className="cand-detail-hr" />
                  <div className="cand-detail-total">
                    <b>TOTAL</b>
                    <b className="mono amber">{r.score} / 100</b>
                  </div>
                </div>
              )}
            </div>
          );
        })}
        {best && (
          <div className="cand-selected">
            <div className="cand-selected-score">
              <span className="score-big">{best.score}</span>
              <span className="cand-selected-denom muted">/100</span>
            </div>
            <div className="cand-selected-title serif">“{best.title}”</div>
            <p className="cand-selected-reason small muted">{best.reason}</p>
            <button className="btn cand-reveal-btn primary big" onClick={onReveal}>
              REVEAL FINAL MOVIE
            </button>
          </div>
        )}
      </div>
    );
  }



  function WhyModal({ topic, onClose }: { topic: string; onClose: () => void }) {
    const isBacktracking = topic === "backtracking";
    return (
      <div className="overlay" onClick={onClose}>
        <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 560 }}>
          <div className="kicker mono tiny amber" style={{ letterSpacing: "0.14em", marginBottom: 6 }}>
            {isBacktracking ? "ALGORITHM EXPLANATION · BACKTRACKING" : "ALGORITHM EXPLANATION"}
          </div>
          <h2 className="serif" style={{ fontSize: "1.4rem", margin: "4px 0 14px 0" }}>
            {isBacktracking ? "Why Does Backtracking Happen?" : "Algorithm Mechanics"}
          </h2>

          <div style={{ marginBottom: 14, background: "var(--surface2)", padding: "12px 14px", borderRadius: "4px", border: "1px solid var(--line)" }}>
            <div className="tiny mono dim" style={{ letterSpacing: "0.08em", marginBottom: 4, textTransform: "uppercase" }}>
              Simple Explanation
            </div>
            <p className="small" style={{ margin: 0, color: "var(--ivory)", lineHeight: 1.5 }}>
              The AI reached a story choice that breaks a rule, so it goes back to its previous choice and tries another option.
            </p>
          </div>

          <div style={{ marginBottom: 16, background: "var(--surface2)", padding: "12px 14px", borderRadius: "4px", border: "1px solid var(--line)" }}>
            <div className="tiny mono dim" style={{ letterSpacing: "0.08em", marginBottom: 4, textTransform: "uppercase" }}>
              Technical Explanation
            </div>
            <p className="small muted" style={{ margin: 0, lineHeight: 1.5 }}>
              Depth-first CSP search with constraint checking. When the domain of future scene variables is wiped out or a precedence / rule gate fails, the search tree prunes this branch, restores previous variable domains via forward checking, and backtracks to explore alternative assignments.
            </p>
          </div>

          <button className="btn primary" onClick={onClose}>
            GOT IT
          </button>
        </div>
      </div>
    );
  }
}

function BriefEditor() {
  const { request, setRequest, meta } = useStore();
  if (!meta) return <div className="dim tiny">loading…</div>;
  const set = (patch: Partial<typeof request>) => setRequest({ ...request, ...patch });
  const toggleC = (id: string) =>
    set({ constraints: request.constraints.includes(id)
      ? request.constraints.filter((c) => c !== id)
      : [...request.constraints, id] });
  const goals = meta.goals.filter((g) => g.genres.includes(request.genre));

  return (
    <div className="brief-editor">
      <div className="field">
        <label>Genre</label>
        <div className="opts">{meta.genres.map((g) => (
          <button
            key={g.id}
            className={`opt ${request.genre === g.id ? "opt-on" : ""}`}
            onClick={() => set({ genre: g.id, goal: meta.default_goal_by_genre[g.id] ?? request.goal })}
          >
            {g.label}
          </button>
        ))}</div>
      </div>
      <div className="field">
        <label>Hero</label>
        <div className="opts">{meta.heroes.map((h) => (
          <button
            key={h.id}
            className={`opt ${request.hero === h.id ? "opt-on" : ""}`}
            onClick={() => set({ hero: h.id })}
          >
            {h.label}
          </button>
        ))}</div>
      </div>
      <div className="field">
        <label>Goal</label>
        <div className="opts">{goals.map((g) => (
          <button
            key={g.id}
            className={`opt ${request.goal === g.id ? "opt-on" : ""}`}
            onClick={() => set({ goal: g.id })}
          >
            {g.label}
          </button>
        ))}</div>
      </div>
      <div className="field">
        <label>Villain</label>
        <div className="opts">{meta.villains.map((v) => (
          <button
            key={v.id}
            className={`opt ${request.villain === v.id ? "opt-on" : ""}`}
            onClick={() => set({ villain: v.id })}
          >
            {v.label}
          </button>
        ))}</div>
      </div>
      <div className="field">
        <label>Ending</label>
        <div className="opts">{meta.endings.map((e) => (
          <button
            key={e.id}
            className={`opt ${request.ending === e.id ? "opt-on" : ""}`}
            onClick={() => set({ ending: e.id })}
          >
            {e.label}
          </button>
        ))}</div>
      </div>
      <div className="field">
        <label>Complexity</label>
        <div className="opts">{meta.complexities.map((c) => (
          <button
            key={c.id}
            className={`opt ${request.complexity === c.id ? "opt-on" : ""}`}
            onClick={() => set({ complexity: c.id })}
          >
            {c.label}
          </button>
        ))}</div>
      </div>
      <div className="field">
        <label>Constraints</label>
        <div className="checks">
          {meta.constraint_options.map((o) => (
            <label
              key={o.id}
              className={`check ${request.constraints.includes(o.id) ? "check-on" : ""}`}
            >
              <input
                type="checkbox"
                checked={request.constraints.includes(o.id)}
                onChange={() => toggleC(o.id)}
              />
              <span>{o.description}</span>
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}

function constraintLabel(id: string, result: any): string {
  const c = result?.report.constraints.find((x: any) => x.id === id);
  if (c) return c.description;
  if (id === "RULES") return CONSTRAINT_SHORT.RULES;
  if (id === "FC") return CONSTRAINT_SHORT.FC;
  return id;
}
