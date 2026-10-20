import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useStore } from "../store";
import { playback, type PlaybackSnapshot } from "../playback";
import { setRunId as cacheSetRunId } from "../streamCache";
import { startRun } from "../api";
import Inspector from "./Inspector";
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
    request, meta, setRunId, result, unsat, setUnsat,
    phase, setPhase, runNo,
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

  const [inspectNode, setInspectNode] = useState<StreamEvent | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const [briefTab, setBriefTab] = useState<"brief" | "constraints">("brief");
  const consoleRef = useRef<HTMLDivElement>(null);
  const storyboardRef = useRef<HTMLDivElement>(null);
  const consoleUserScrolledRef = useRef(false);
  const storyboardUserScrolledRef = useRef(false);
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

    const statusOf = new Map<number, NodeStatus>();
    const failInfo = new Map<number, { id: string; reason: string }>();

    for (const ev of events) {
      const d = ev.data ?? {};
      switch (ev.type) {
        case "SEARCH_STARTED":
          algorithm = d.algorithm ?? "";
          break;
        case "STATE_CREATED": {
          const n = d.node as SearchNode;
          nodes.set(n.id, n);
          statusOf.set(n.id, n.status === "active" ? "active" : n.status);
          if (d.constraints) constraints = d.constraints;
          byScene.set(n.scene, [...(byScene.get(n.scene) ?? []), n]);
          break;
        }
        case "CONSTRAINT_FAILED": {
          const nid = d.node as number;
          statusOf.set(nid, "rejected");
          failInfo.set(nid, { id: d.constraint_id, reason: d.reason });
          lastFail = { id: d.constraint_id, reason: d.reason };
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
          break;
        }
        case "BACKTRACK_COMPLETED":
          trying = d.trying;
          break;
        case "CANDIDATE_COMPLETED": {
          statusOf.set(d.node as number, "candidate");
          candidate = d.candidate;
          candidates = [...candidates, d.candidate];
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

    // current path = the deepest *live* decision point, in scene order.
    // Priority: active > candidate (once a candidate exists and we are watching)
    // > deepest node that is not rejected/dead_end/exhausted.
    const isLive = (st: NodeStatus | undefined) =>
      st === "active" || st === "candidate" ||
      (st !== "rejected" && st !== "dead_end" && st !== "exhausted");

    let deepest = 0;
    for (const [id, st] of statusOf) {
      if (!isLive(st)) continue;
      const other = nodes.get(deepest);
      const thisNode = nodes.get(id)!;
      if (!other || thisNode.depth > other.depth ||
          (thisNode.depth === other.depth && id > deepest)) {
        deepest = id;
      }
    }
    let cur: SearchNode | undefined = nodes.get(deepest);
    while (cur && cur.value) {
      currentPath.unshift({ scene: cur.scene, value: cur.value, nodeId: cur.id, status: "active" });
      cur = cur.parent != null ? nodes.get(cur.parent) : undefined;
    }

    for (const scene of [...byScene.keys()].sort((a, b) => a - b)) {
      treeRows.push({ scene, nodes: byScene.get(scene)! });
    }

    // final path = the chosen candidate's node chain (kept visible after eval)
    let finalPath: number[] = [];
    if (selected && candidate) {
      for (const [id, st] of statusOf) if (st === "candidate") finalPath.push(id);
    }

    return {
      nodes, statusOf, failInfo, currentPath, treeRows, constraints, lastFail,
      lastBacktrack, lastBacktrackPath, trying, candidate, candidates, stats, algorithm,
      lastConstraintCheck, heuristicRows, selected, finalPath,
    };
  }, [events]);

  // Handle scroll events on console: detect if user scrolled away from bottom
  const onConsoleScroll = () => {
    const el = consoleRef.current;
    if (!el) return;
    const isNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    consoleUserScrolledRef.current = !isNearBottom;
  };

  // Handle scroll events on storyboard: detect if user scrolled away from bottom
  const onStoryboardScroll = () => {
    const el = storyboardRef.current;
    if (!el) return;
    const isNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    storyboardUserScrolledRef.current = !isNearBottom;
  };

  // Auto-scroll console: only scroll down if user hasn't scrolled up
  useEffect(() => {
    const el = consoleRef.current;
    if (el && !consoleUserScrolledRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [events.length]);

  // Auto-scroll storyboard: only scroll down if user hasn't scrolled up
  useEffect(() => {
    const el = storyboardRef.current;
    if (el && !storyboardUserScrolledRef.current) {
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
      const id = await startRun(request);
      cacheSetRunId(id);
      setRunId(id);
      setUnsat(false);
      setIsBackToSearch(false);
      consoleUserScrolledRef.current = false;
      storyboardUserScrolledRef.current = false;
      setPhase("directing");
      playback.newRun(id);
    } catch (e: any) {
      setWhy(`Could not reach the backend: ${e.message}`);
    }
  };

  const onRewatch = () => {
    setIsBackToSearch(false);
    consoleUserScrolledRef.current = false;
    storyboardUserScrolledRef.current = false;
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

  return (
    <div>
      {/* ==================== TOP CONTROL BAR ==================== */}
      <div className="top-control-bar">
        <div className="tcb-section">
          <div className="tcb-label">PROJECT</div>
          <div className="tcb-value serif">
            {result ? result.final_story.title : "UNTITLED PRODUCTION"}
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
              <button className="btn" style={{ marginTop: 8 }} onClick={() => { playback.stop(); setPhase("brief"); }}>
                EDIT BRIEF
              </button>
            </div>
          )}

          {showEval && result ? (
            <CandidateEval />
          ) : (
            <>
              <Storyboard
                view={view}
                onInspect={setInspectNode}
                phase={phase}
                storyboardRef={storyboardRef}
                onScroll={onStoryboardScroll}
              />
              {view.lastBacktrack && (
                <div className="backtrack-notice">
                  <b className="amber">↶ BACKTRACK</b> — abandoned state #{view.lastBacktrack.from}, returned to
                  decision point #{view.lastBacktrack.to}.
                  {view.trying && <>Now trying <b>{view.trying}</b>.</>}
                  <div className="backtrack-reason">{view.lastBacktrack.reason}</div>
                </div>
              )}
            </>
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
      {inspectNode && <NodeModal ev={inspectNode} onClose={() => setInspectNode(null)} />}
      {drawer && <Inspector onClose={() => setDrawer(false)} />}
      {why && <WhyModal topic={why} onClose={() => setWhy(null)} />}
    </div>
  );

  // ---------- local sub-components (closures over state) ----------

  function CurrentPathStrip({ path, backtrackPath, trying, selected }: any) {
    if (!path.length && !backtrackPath.length) return null;
    const showing = backtrackPath.length ? backtrackPath : path;
    const abandonedTip = backtrackPath.length ? backtrackPath[backtrackPath.length - 1] : null;
    return (
      <div className="cpath">
        <div className="cpath-label">CURRENT PATH</div>
        <div className="cpath-row">
          {showing.map((id: number, i: number) => {
            const n = view.nodes.get(id);
            const isBacktrackTip = id === abandonedTip;
            const isFinal = selected ? view.finalPath.includes(id) : false;
            const isTrying = trying && i === showing.length - 1 && n?.value === trying;
            let cls = "cstep";
            if (isTrying) cls += " cstep-trying";
            else if (isBacktrackTip) cls += " cstep-abandoned";
            else if (isFinal) cls += " cstep-final";
            else if (i === showing.length - 1) cls += " cstep-current";
            return (
              <span key={id} className={cls}>
                <span className="cstep-sc">SC {String(n?.scene ?? "?").padStart(2, "0")}</span>
                <span className="cstep-ev">{n?.value ?? "…"}</span>
                {isTrying && <span className="cstep-arrow">→</span>}
                {isBacktrackTip && <span className="cstep-bt">↶</span>}
              </span>
            );
          })}
        </div>
        {trying && path.length === 0 && (
          <div className="cpath-hint">trying alternative: <b>{trying}</b></div>
        )}
      </div>
    );
  }

  function Storyboard({ view, onInspect, phase, storyboardRef, onScroll }: any) {
    if (phase === "brief") {
      return (
        <div className="storyboard-empty">
          <div className="storyboard-empty-icon">
            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
              <rect x="2" y="2" width="20" height="20" rx="2" />
              <path d="M7 2v20M17 2v20M2 7h20M2 17h20" />
            </svg>
          </div>
          <div className="storyboard-empty-text serif">
            The storyboard will be built here — live — by the search.
          </div>
          <div className="storyboard-empty-hint tiny dim">
            Press ▶ DIRECT MOVIE. Use STEP to advance one algorithm event at a time.
          </div>
        </div>
      );
    }
    return (
      <div className="storyboard" ref={storyboardRef} onScroll={onScroll}>
        <CurrentPathStrip
          path={view.currentPath}
          backtrackPath={view.lastBacktrackPath}
          trying={view.trying}
          selected={view.selected}
        />
        <div className="beat">
          <div className="scene-no">START</div>
          <div className="connector">↓</div>
          <div className="beat-col">
            <button className="scard scard-root" style={{ cursor: "default" }}>
              <div className="scard-head">
                <span className="scard-ev">A STORY BEGINS</span>
                <span className="scard-conf">root state</span>
              </div>
            </button>
          </div>
        </div>
        {view.treeRows.map((row: any) => (
          <div key={row.scene} className="beat">
            <div className="scene-no">SC {String(row.scene).padStart(2, "0")}</div>
            <div className="connector">
              {row.nodes.some((n: SearchNode) => {
                const st = view.statusOf.get(n.id);
                return st === "active" || st === "candidate";
              }) ? "↓" : "·"}
            </div>
            <div className="beat-col">
              <div className="tree-row">
                {row.nodes.map((n: SearchNode) => {
                  const st = view.statusOf.get(n.id);
                  const isFinal = view.finalPath.includes(n.id);
                  let cls: string;
                  if (isFinal) {
                    cls = "tnode tnode-final";
                  } else if (st === "rejected" || st === "dead_end") {
                    cls = "tnode tnode-rejected";
                  } else if (st === "candidate") {
                    cls = "tnode tnode-candidate";
                  } else if (st === "active") {
                    cls = "tnode tnode-current";
                  } else if (st === "exhausted") {
                    cls = "tnode tnode-exhausted";
                  } else {
                    cls = "tnode";
                  }
                  return (
                    <button
                      key={n.id}
                      className={cls}
                      onClick={() => onInspect({ seq: n.id, type: "STATE_CREATED", data: { node: n, constraints: view.constraints } })}
                      title={view.failInfo.get(n.id)?.reason ?? n.value}
                    >
                      {n.value}
                      {(st === "rejected" || st === "dead_end") && <span className="tnode-x">✕</span>}
                      {st === "candidate" && <span className="tnode-star">★</span>}
                      {isFinal && <span className="tnode-gold">◆</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  }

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

  function NodeModal({ ev, onClose }: { ev: StreamEvent; onClose: () => void }) {
    const n = ev.data.node as SearchNode;
    const fail = view.failInfo.get(n.id);
    return (
      <div className="overlay" onClick={onClose}>
        <div className="modal" onClick={(e) => e.stopPropagation()}>
          <h2 className="serif">{String(n.value ?? "root").toUpperCase()}</h2>
          <p className="muted small">
            state #{n.id} · scene {n.scene} · depth {n.depth} · status{" "}
            <b className={fail ? "bad" : "ok"}>{view.statusOf.get(n.id)}</b>
          </p>
          {fail && (
            <>
              <div className="panel-title">CONSTRAINT EVALUATION</div>
              <p className="bad mono small">{fail.id}: {fail.reason}</p>
            </>
          )}
          {!fail && (
            <p className="ok small">This state passed every applicable constraint and forward checking.</p>
          )}
          <div className="panel-title" style={{ marginTop: 12 }}>ASSIGNMENT SO FAR</div>
          <div className="mono tiny muted">
            {Object.entries(n.assignment ?? {}).map(([s, v]) => `s${s}:${v}`).join("  →  ")}
          </div>
          <button className="btn" style={{ marginTop: 14 }} onClick={onClose}>CLOSE</button>
        </div>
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
