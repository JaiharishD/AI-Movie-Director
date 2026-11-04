import React, { useMemo, useState, useRef, useEffect, useCallback } from "react";
import type { SearchNode, StreamEvent } from "../types-extra";

const NODE_WIDTH = 138;
const NODE_HEIGHT = 54;
const ROW_GAP = 56;
const H_GAP = 22;

export interface TreeViewData {
  nodes: Map<number, SearchNode>;
  currentPath: { scene: number; value: string; nodeId: number; status: string }[];
  statusOf: Map<number, string>;
  failInfo: Map<number, { id: string; reason: string }>;
  lastFail: { id: string; reason: string } | null;
  lastBacktrack: { from: number; to: number; reason: string } | null;
  trying: string | null;
  candidate: { label: string; assignment: Record<string, string> } | null;
  candidates: { label: string; assignment: Record<string, string> }[];
  stats: Record<string, number> | null;
  algorithm: string;
  selected: { label: string; score: number; reason: string; title: string } | null;
  finalPath: number[];
  constraints?: { id: string; status: string }[];
}

interface LayoutNode {
  id: number;
  node: SearchNode;
  scene: number;
  depth: number;
  status: string;
  x: number;
  y: number;
  width: number;
  children: LayoutNode[];
  parent: LayoutNode | null;
  isCurrentPath: boolean;
  isFinalPath: boolean;
  isActiveTip: boolean;
  isDecisionPoint: boolean;
  isAbandonedTip: boolean;
  failReason?: string;
  constraintId?: string | null;
}

function formatLabel(val: string | null): string {
  if (!val) return "A STORY BEGINS";
  return val.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export default function SearchTree({
  view,
  onInspectNode,
  phase,
}: {
  view: TreeViewData;
  onInspectNode?: (ev: StreamEvent) => void;
  phase: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState({ x: 40, y: 30 });
  const [zoom, setZoom] = useState(1);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const panStartRef = useRef({ x: 0, y: 0 });

  // Filter toggles
  const [showCurrentPathOnly, setShowCurrentPathOnly] = useState(false);
  const [showRejected, setShowRejected] = useState(true);
  const [showAllExplored, setShowAllExplored] = useState(true);

  // Selected node modal state
  const [activeModalNode, setActiveModalNode] = useState<{
    node: SearchNode;
    status: string;
    failReason?: string;
    constraintId?: string | null;
    isFinal: boolean;
    isCurrent: boolean;
  } | null>(null);

  const currentPathSet = useMemo(
    () => new Set(view.currentPath.map((p) => p.nodeId)),
    [view.currentPath]
  );
  const finalPathSet = useMemo(() => new Set(view.finalPath), [view.finalPath]);

  // Deepest active node = tip of the current search path
  const activeTipId = useMemo(() => {
    if (view.currentPath.length === 0) return null;
    return view.currentPath[view.currentPath.length - 1].nodeId;
  }, [view.currentPath]);

  const abandonedTipId = view.lastBacktrack?.from ?? null;
  const decisionPointId = view.lastBacktrack?.to ?? null;

  // -------------------------------------------------------------
  // 1. Build the tidy tree layout
  // -------------------------------------------------------------
  const { layoutNodes, edges, bounds, maxDepth } = useMemo(() => {
    const rawNodes = view.nodes;
    if (rawNodes.size === 0) {
      return { layoutNodes: [], edges: [], bounds: { minX: 0, maxX: 400, minY: 0, maxY: 300, width: 400, height: 300 }, maxDepth: 0 };
    }

    // Map parent -> list of child IDs
    const childrenMap = new Map<number, number[]>();
    for (const [id, n] of rawNodes) {
      if (id === 0) continue;
      const pid = n.parent ?? 0;
      const list = childrenMap.get(pid) ?? [];
      list.push(id);
      childrenMap.set(pid, list);
    }

    // Build hierarchical layout objects
    function buildHierarchy(id: number, parentNode: LayoutNode | null): LayoutNode | null {
      const sn = rawNodes.get(id) ?? {
        id,
        parent: parentNode?.id ?? null,
        scene: 0,
        value: "START",
        depth: 0,
        status: "root" as const,
        reason: "",
        constraint_id: null,
        children: [],
        order: id,
      };

      const st = view.statusOf.get(id) ?? sn.status;
      const isRejected = st === "rejected" || st === "dead_end";

      // If user turned off rejected branches, prune rejected nodes (unless it's the active tip)
      if (!showRejected && isRejected && id !== activeTipId) {
        return null;
      }

      const fail = view.failInfo.get(id);

      const ln: LayoutNode = {
        id,
        node: sn,
        scene: sn.scene ?? 0,
        depth: sn.depth ?? 0,
        status: st,
        x: 0,
        y: 0,
        width: NODE_WIDTH + H_GAP,
        children: [],
        parent: parentNode,
        isCurrentPath: currentPathSet.has(id),
        isFinalPath: finalPathSet.has(id),
        isActiveTip: id === activeTipId,
        isAbandonedTip: id === abandonedTipId,
        isDecisionPoint: id === decisionPointId,
        failReason: fail?.reason ?? sn.reason,
        constraintId: fail?.id ?? sn.constraint_id,
      };

      const childIds = childrenMap.get(id) ?? [];
      for (const cid of childIds) {
        const childLayout = buildHierarchy(cid, ln);
        if (childLayout) {
          ln.children.push(childLayout);
        }
      }

      return ln;
    }

    const root = buildHierarchy(0, null);
    if (!root) {
      return { layoutNodes: [], edges: [], bounds: { minX: 0, maxX: 400, minY: 0, maxY: 300, width: 400, height: 300 }, maxDepth: 0 };
    }

    // Pass 1: compute widths bottom-up
    function computeWidths(n: LayoutNode): number {
      if (n.children.length === 0) {
        n.width = NODE_WIDTH + H_GAP;
        return n.width;
      }
      let sum = 0;
      for (const c of n.children) {
        sum += computeWidths(c);
      }
      n.width = Math.max(NODE_WIDTH + H_GAP, sum);
      return n.width;
    }
    computeWidths(root);

    // Pass 2: assign (x, y) coordinates top-down
    let foundMaxDepth = 0;
    function assignPositions(n: LayoutNode, leftX: number, depth: number) {
      n.depth = depth;
      if (depth > foundMaxDepth) foundMaxDepth = depth;
      n.y = 50 + depth * (NODE_HEIGHT + ROW_GAP);

      if (n.children.length === 0) {
        n.x = leftX + n.width / 2;
      } else {
        let sumChildren = 0;
        for (const c of n.children) sumChildren += c.width;
        const offset = Math.max(0, (n.width - sumChildren) / 2);

        let curX = leftX + offset;
        for (const c of n.children) {
          assignPositions(c, curX, depth + 1);
          curX += c.width;
        }
        const first = n.children[0];
        const last = n.children[n.children.length - 1];
        n.x = (first.x + last.x) / 2;
      }
    }
    assignPositions(root, 40, 0);

    // Collect all nodes into a flat list and generate edges
    const flatNodes: LayoutNode[] = [];
    const edgeList: {
      id: string;
      from: LayoutNode;
      to: LayoutNode;
      isFinal: boolean;
      isCurrent: boolean;
      isAbandoned: boolean;
    }[] = [];

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    function collect(n: LayoutNode) {
      flatNodes.push(n);
      const halfW = NODE_WIDTH / 2;
      if (n.x - halfW < minX) minX = n.x - halfW;
      if (n.x + halfW > maxX) maxX = n.x + halfW;
      if (n.y < minY) minY = n.y;
      if (n.y + NODE_HEIGHT > maxY) maxY = n.y + NODE_HEIGHT;

      for (const c of n.children) {
        const isFinal = n.isFinalPath && c.isFinalPath;
        const isCurrent = n.isCurrentPath && c.isCurrentPath;
        const isAbandoned = n.isAbandonedTip || c.isAbandonedTip;
        edgeList.push({
          id: `${n.id}->${c.id}`,
          from: n,
          to: c,
          isFinal,
          isCurrent,
          isAbandoned,
        });
        collect(c);
      }
    }
    collect(root);

    if (minX === Infinity) {
      minX = 0; maxX = 400; minY = 0; maxY = 300;
    }

    return {
      layoutNodes: flatNodes,
      edges: edgeList,
      bounds: {
        minX: minX - 40,
        maxX: maxX + 40,
        minY: Math.max(0, minY - 30),
        maxY: maxY + 50,
        width: Math.max(500, maxX - minX + 80),
        height: Math.max(400, maxY - minY + 80),
      },
      maxDepth: foundMaxDepth,
    };
  }, [
    view.nodes,
    view.statusOf,
    view.failInfo,
    showRejected,
    currentPathSet,
    finalPathSet,
    activeTipId,
    abandonedTipId,
    decisionPointId,
  ]);

  // -------------------------------------------------------------
  // 2. Pan and Zoom handling
  // -------------------------------------------------------------
  const handleFitToView = useCallback(() => {
    const el = containerRef.current;
    if (!el || bounds.width <= 0 || bounds.height <= 0) return;
    const cw = el.clientWidth;
    const ch = el.clientHeight;
    if (cw <= 0 || ch <= 0) return;

    const scaleX = (cw - 40) / bounds.width;
    const scaleY = (ch - 60) / bounds.height;
    const nextZoom = Math.min(Math.max(Math.min(scaleX, scaleY), 0.15), 1.25);

    // Center horizontally and set top padding
    const nextPanX = (cw - (bounds.maxX - bounds.minX) * nextZoom) / 2 - bounds.minX * nextZoom;
    const nextPanY = 20 - bounds.minY * nextZoom;

    setZoom(nextZoom);
    setPan({ x: nextPanX, y: nextPanY });
  }, [bounds]);

  // Initial auto-fit when tree first gets nodes
  const hasAutoFittedRef = useRef(false);
  useEffect(() => {
    if (!hasAutoFittedRef.current && layoutNodes.length > 0) {
      hasAutoFittedRef.current = true;
      handleFitToView();
    }
  }, [layoutNodes.length, handleFitToView]);

  // Auto-pan to keep active frontier visible during live directing
  useEffect(() => {
    if (phase !== "directing" || !activeTipId) return;
    const activeNode = layoutNodes.find((n) => n.id === activeTipId);
    if (!activeNode || !containerRef.current) return;

    const el = containerRef.current;
    const screenX = activeNode.x * zoom + pan.x;
    const screenY = activeNode.y * zoom + pan.y;

    // If node is outside the visible viewport with a margin, gently center on it
    const margin = 70;
    if (
      screenX < margin ||
      screenX > el.clientWidth - margin ||
      screenY < margin ||
      screenY > el.clientHeight - margin
    ) {
      setPan({
        x: el.clientWidth / 2 - activeNode.x * zoom,
        y: Math.max(20, el.clientHeight / 2 - activeNode.y * zoom),
      });
    }
  }, [activeTipId, phase, zoom, layoutNodes]);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    setIsDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    panStartRef.current = { ...pan };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDragging) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    setPan({
      x: panStartRef.current.x + dx,
      y: panStartRef.current.y + dy,
    });
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const el = containerRef.current;
    if (!el) return;

    const rect = el.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;

    const factor = e.deltaY < 0 ? 1.15 : 0.87;
    const newZoom = Math.min(Math.max(zoom * factor, 0.2), 2.5);

    // Zoom centered on pointer
    const newPanX = mouseX - (mouseX - pan.x) * (newZoom / zoom);
    const newPanY = mouseY - (mouseY - pan.y) * (newZoom / zoom);

    setZoom(newZoom);
    setPan({ x: newPanX, y: newPanY });
  };

  const handleNodeClick = (n: LayoutNode, e: React.MouseEvent) => {
    e.stopPropagation();
    setActiveModalNode({
      node: n.node,
      status: n.status,
      failReason: n.failReason,
      constraintId: n.constraintId,
      isFinal: n.isFinalPath,
      isCurrent: n.isCurrentPath,
    });
    // Also notify parent inspector if provided
    onInspectNode?.({
      seq: n.id,
      type: "STATE_CREATED",
      data: { node: n.node, constraints: view.constraints ?? [] },
    });
  };

  // -------------------------------------------------------------
  // Render
  // -------------------------------------------------------------
  if (phase === "brief" && layoutNodes.length <= 1) {
    return (
      <div className="storyboard-empty">
        <div className="storyboard-empty-icon">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="12" cy="5" r="3" />
            <circle cx="6" cy="18" r="3" />
            <circle cx="18" cy="18" r="3" />
            <path d="M12 8v4m-6 3l6-3 6 3" />
          </svg>
        </div>
        <div className="storyboard-empty-text serif">
          The classical AI search tree will grow here in real time.
        </div>
        <div className="storyboard-empty-hint tiny dim">
          Click <b>▶ DIRECT MOVIE</b> to watch the decision tree branch, test rules, reject conflicts, and backtrack.
        </div>
      </div>
    );
  }

  return (
    <div className="search-tree-wrapper">
      {/* ---------- Compact interactive toolbar ---------- */}
      <div className="tree-toolbar">
        <div className="tree-toolbar-left">
          <button className="btn tree-tool-btn" onClick={handleFitToView} title="Fit entire tree to view">
            <span className="tree-tool-icon">⛶</span> FIT TO VIEW
          </button>
          <button
            className="btn tree-tool-btn"
            onClick={() => setZoom((z) => Math.min(2.5, z * 1.2))}
            title="Zoom In"
          >
            ＋
          </button>
          <button
            className="btn tree-tool-btn"
            onClick={() => setZoom((z) => Math.max(0.2, z / 1.2))}
            title="Zoom Out"
          >
            －
          </button>
          <button
            className="btn tree-tool-btn"
            onClick={() => {
              setZoom(1);
              setPan({ x: 40, y: 30 });
            }}
            title="Reset Zoom to 100%"
          >
            1:1
          </button>
        </div>

        <div className="tree-toolbar-right">
          <label className={`tree-toggle ${showCurrentPathOnly ? "tree-toggle-on" : ""}`} title="Highlight active search path">
            <input
              type="checkbox"
              checked={showCurrentPathOnly}
              onChange={(e) => setShowCurrentPathOnly(e.target.checked)}
            />
            <span>Current Path</span>
          </label>

          <label className={`tree-toggle ${showRejected ? "tree-toggle-on" : ""}`} title="Toggle visibility of rejected branches">
            <input
              type="checkbox"
              checked={showRejected}
              onChange={(e) => setShowRejected(e.target.checked)}
            />
            <span>Rejected ({view.stats?.states_rejected ?? 0})</span>
          </label>

          <label className={`tree-toggle ${showAllExplored ? "tree-toggle-on" : ""}`} title="Show all explored states">
            <input
              type="checkbox"
              checked={showAllExplored}
              onChange={(e) => setShowAllExplored(e.target.checked)}
            />
            <span>All ({layoutNodes.length})</span>
          </label>
        </div>
      </div>

      {/* ---------- Backtrack notification banner ---------- */}
      {view.lastBacktrack && (
        <div className="tree-backtrack-banner">
          <div className="tb-badge">↶ BACKTRACK</div>
          <div className="tb-text">
            Abandoned State <b>#{view.lastBacktrack.from}</b> → Returned to Decision Point{" "}
            <b>#{view.lastBacktrack.to}</b>.
            {view.lastBacktrack.reason && (
              <span className="tb-reason">↳ {view.lastBacktrack.reason}</span>
            )}
            {view.trying && (
              <span className="tb-trying">
                Now exploring alternative: <b>{formatLabel(view.trying)}</b>
              </span>
            )}
          </div>
        </div>
      )}

      {/* ---------- SVG Canvas Container ---------- */}
      <div
        ref={containerRef}
        className={`tree-canvas-container ${isDragging ? "dragging" : ""}`}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onWheel={handleWheel}
      >
        <svg
          className="tree-svg"
          width="100%"
          height="100%"
          style={{ cursor: isDragging ? "grabbing" : "grab" }}
        >
          <defs>
            {/* Arrow markers */}
            <marker
              id="arrow-default"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#3a3226" />
            </marker>
            <marker
              id="arrow-amber"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#e8a33d" />
            </marker>
            <marker
              id="arrow-gold"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#d4af6a" />
            </marker>
            <marker
              id="arrow-red"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#a34448" />
            </marker>

            {/* Glowing filters */}
            <filter id="gold-glow" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="3" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <filter id="amber-glow" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="3" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
            {/* Background scene tier guide lines */}
            {Array.from({ length: Math.min(11, maxDepth + 2) }).map((_, d) => {
              const tierY = 50 + d * (NODE_HEIGHT + ROW_GAP);
              return (
                <g key={`tier-${d}`} className="tree-tier-guide" opacity="0.35">
                  <line
                    x1={bounds.minX - 100}
                    y1={tierY + NODE_HEIGHT / 2}
                    x2={bounds.maxX + 100}
                    y2={tierY + NODE_HEIGHT / 2}
                    stroke="var(--line)"
                    strokeDasharray="4 6"
                    strokeWidth="1"
                  />
                  <text
                    x={bounds.minX - 90}
                    y={tierY + NODE_HEIGHT / 2 - 6}
                    fill="var(--dim)"
                    fontSize="10"
                    fontFamily="var(--mono)"
                    letterSpacing="0.08em"
                  >
                    {d === 0 ? "ROOT" : `SCENE ${String(d).padStart(2, "0")}`}
                  </text>
                </g>
              );
            })}

            {/* Directed Edges */}
            {edges.map((e) => {
              const startX = e.from.x;
              const startY = e.from.y + NODE_HEIGHT;
              const endX = e.to.x;
              const endY = e.to.y;

              const c1Y = startY + (endY - startY) * 0.45;
              const c2Y = startY + (endY - startY) * 0.55;
              const pathD = `M ${startX} ${startY} C ${startX} ${c1Y}, ${endX} ${c2Y}, ${endX} ${endY}`;

              let strokeColor = "#3a3226";
              let strokeWidth = 1.5;
              let marker = "url(#arrow-default)";
              let dash = "none";
              let opacity = 0.85;

              if (e.isFinal) {
                strokeColor = "#d4af6a";
                strokeWidth = 3;
                marker = "url(#arrow-gold)";
                opacity = 1;
              } else if (e.isCurrent) {
                strokeColor = "#e8a33d";
                strokeWidth = 2.5;
                marker = "url(#arrow-amber)";
                opacity = 1;
              } else if (e.isAbandoned) {
                strokeColor = "#a34448";
                strokeWidth = 1.5;
                dash = "4 3";
                marker = "url(#arrow-red)";
                opacity = 0.7;
              }

              if (showCurrentPathOnly && !e.isCurrent && !e.isFinal) {
                opacity = 0.18;
              }

              return (
                <path
                  key={e.id}
                  d={pathD}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={strokeWidth}
                  strokeDasharray={dash}
                  markerEnd={marker}
                  opacity={opacity}
                  style={e.isFinal ? { filter: "url(#gold-glow)" } : undefined}
                />
              );
            })}

            {/* Tree Nodes */}
            {layoutNodes.map((n) => {
              const isRoot = n.id === 0;
              const isRejected = n.status === "rejected" || n.status === "dead_end";
              const isCandidate = n.status === "candidate";
              const isFinal = n.isFinalPath;
              const isCurrent = n.isCurrentPath;
              const isActiveTip = n.isActiveTip;
              const isDecisionPoint = n.isDecisionPoint;

              let nodeOpacity = 1;
              if (showCurrentPathOnly && !isCurrent && !isFinal) {
                nodeOpacity = 0.22;
              }

              // Card styling colors
              let stroke = "var(--line2)";
              let fill = "var(--surface)";
              let textHeader = "var(--dim)";
              let textTitle = "var(--text)";
              let badgeText = "";
              let badgeColor = "var(--dim)";

              if (isRoot) {
                stroke = "var(--gold)";
                fill = "var(--surface3)";
                textHeader = "var(--gold)";
                badgeText = "ROOT";
                badgeColor = "var(--gold)";
              } else if (isFinal) {
                stroke = "var(--gold)";
                fill = "rgba(212, 175, 106, 0.12)";
                textHeader = "var(--gold)";
                textTitle = "var(--ivory)";
                badgeText = "◆ WINNER";
                badgeColor = "var(--gold)";
              } else if (isCandidate) {
                stroke = "var(--green)";
                fill = "rgba(127, 166, 106, 0.14)";
                textHeader = "var(--green)";
                textTitle = "var(--ivory)";
                badgeText = "★ CANDIDATE";
                badgeColor = "var(--green)";
              } else if (isActiveTip) {
                stroke = "var(--amber)";
                fill = "rgba(232, 163, 61, 0.16)";
                textHeader = "var(--amber)";
                badgeText = "● ACTIVE";
                badgeColor = "var(--amber)";
              } else if (isRejected) {
                stroke = "var(--red)";
                fill = "rgba(163, 68, 72, 0.16)";
                textHeader = "var(--red)";
                textTitle = "var(--muted)";
                badgeText = n.constraintId ? `✕ ${n.constraintId}` : "✕ REJECTED";
                badgeColor = "var(--red)";
              } else if (isDecisionPoint) {
                stroke = "var(--amber)";
                fill = "var(--surface2)";
                textHeader = "var(--amber)";
                badgeText = "↶ RETRIED";
                badgeColor = "var(--amber)";
              } else if (isCurrent) {
                stroke = "var(--amber)";
                fill = "var(--surface2)";
                textHeader = "var(--amber)";
                badgeText = "✓ PATH";
                badgeColor = "var(--amber)";
              } else if (n.status === "exhausted") {
                stroke = "var(--line)";
                fill = "var(--bg2)";
                textHeader = "var(--dim)";
                badgeText = "∅ EXHAUSTED";
                badgeColor = "var(--dim)";
              } else {
                stroke = "var(--line2)";
                fill = "var(--surface)";
                badgeText = "✓ VALID";
                badgeColor = "var(--green)";
              }

              const left = n.x - NODE_WIDTH / 2;
              const top = n.y;

              return (
                <g
                  key={n.id}
                  className="tree-node-group"
                  opacity={nodeOpacity}
                  onClick={(e) => handleNodeClick(n, e)}
                  style={{ cursor: "pointer" }}
                >
                  {/* Active pulsing aura if this is the search frontier */}
                  {isActiveTip && (
                    <rect
                      x={left - 4}
                      y={top - 4}
                      width={NODE_WIDTH + 8}
                      height={NODE_HEIGHT + 8}
                      rx="10"
                      fill="none"
                      stroke="var(--amber)"
                      strokeWidth="1.5"
                      opacity="0.6"
                      className="pulse-aura"
                    />
                  )}

                  {/* Main Node Box */}
                  <rect
                    x={left}
                    y={top}
                    width={NODE_WIDTH}
                    height={NODE_HEIGHT}
                    rx="6"
                    fill={fill}
                    stroke={stroke}
                    strokeWidth={isFinal ? 2.5 : isActiveTip ? 2 : 1.2}
                    style={isFinal ? { filter: "url(#gold-glow)" } : undefined}
                  />

                  {/* Top Bar: Scene + State ID */}
                  <text
                    x={left + 8}
                    y={top + 16}
                    fill={textHeader}
                    fontSize="9.5"
                    fontFamily="var(--mono)"
                    letterSpacing="0.06em"
                    fontWeight="600"
                  >
                    {isRoot ? "ROOT · #0" : `SC ${String(n.scene).padStart(2, "0")} · #${n.id}`}
                  </text>

                  {/* Badge in top right */}
                  {badgeText && (
                    <text
                      x={left + NODE_WIDTH - 8}
                      y={top + 16}
                      fill={badgeColor}
                      fontSize="8.5"
                      fontFamily="var(--mono)"
                      fontWeight="bold"
                      textAnchor="end"
                    >
                      {badgeText}
                    </text>
                  )}

                  {/* Center line: Event Name */}
                  <text
                    x={left + 8}
                    y={top + 34}
                    fill={textTitle}
                    fontSize="11"
                    fontFamily="var(--serif)"
                    fontWeight="600"
                    style={{
                      textDecoration: isRejected ? "line-through" : "none",
                      textDecorationColor: "var(--red)",
                    }}
                  >
                    {isRoot ? "Story Start" : formatLabel(n.node.value)}
                  </text>

                  {/* Subtitle / Constraint failure preview */}
                  <text
                    x={left + 8}
                    y={top + 47}
                    fill={isRejected ? "var(--red)" : "var(--dim)"}
                    fontSize="8.5"
                    fontFamily="var(--mono)"
                  >
                    {isRejected
                      ? n.failReason
                        ? n.failReason.length > 20
                          ? n.failReason.slice(0, 18) + "…"
                          : n.failReason
                        : "Violated rule"
                      : isFinal
                      ? "Selected Cut"
                      : isCandidate
                      ? "Complete Story"
                      : isDecisionPoint
                      ? "Alternatives Tried"
                      : `depth ${n.depth}`}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>

        {/* Tree status overlay footer */}
        <div className="tree-stats-overlay">
          <span>
            <b>Explored:</b> {layoutNodes.length} states
          </span>
          <span className="tso-sep">·</span>
          <span>
            <b>Max Depth:</b> Scene {maxDepth}/10
          </span>
          <span className="tso-sep">·</span>
          <span>
            <b>Backtracks:</b> {view.stats?.backtracks ?? 0}
          </span>
          <span className="tso-sep">·</span>
          <span>
            <b>Candidates:</b> {view.candidates.length}
          </span>
          {view.selected && (
            <>
              <span className="tso-sep">·</span>
              <span className="tso-winner">
                <b>Winning Cut:</b> Candidate {view.selected.label} ({view.selected.score}/100)
              </span>
            </>
          )}
        </div>
      </div>

      {/* ---------- Beginner-Friendly Node Details Modal ---------- */}
      {activeModalNode && (
        <div className="overlay" onClick={() => setActiveModalNode(null)}>
          <div className="modal tree-inspect-modal" onClick={(e) => e.stopPropagation()}>
            <div className="tree-modal-header">
              <div>
                <div className="kicker mono tiny amber" style={{ letterSpacing: "0.14em" }}>
                  {activeModalNode.node.id === 0
                    ? "ROOT DECISION POINT"
                    : `SCENE ${String(activeModalNode.node.scene).padStart(2, "0")} · STATE #${activeModalNode.node.id}`}
                </div>
                <h2 className="serif" style={{ fontSize: "1.45rem", margin: "4px 0" }}>
                  {formatLabel(activeModalNode.node.value)}
                </h2>
              </div>
              <div className="tree-modal-status-badge">
                <span
                  className={`pill ${
                    activeModalNode.isFinal
                      ? "amber"
                      : activeModalNode.status === "candidate"
                      ? "ok"
                      : activeModalNode.status === "rejected" || activeModalNode.status === "dead_end"
                      ? "bad"
                      : "ok"
                  }`}
                >
                  {activeModalNode.isFinal
                    ? "WINNING MOVIE CUT"
                    : activeModalNode.status === "candidate"
                    ? "VALID CANDIDATE"
                    : activeModalNode.status === "rejected"
                    ? "REJECTED STATE"
                    : activeModalNode.status === "dead_end"
                    ? "DEAD END (FC)"
                    : activeModalNode.status === "exhausted"
                    ? "EXHAUSTED"
                    : "VALID EXPLORED"}
                </span>
              </div>
            </div>

            {/* Plain English Section */}
            <div className="tree-modal-section plain-english-card">
              <div className="tms-title">WHAT HAPPENED HERE (PLAIN ENGLISH)</div>

              <div className="tms-item">
                <span className="tms-label">Choice Tested:</span>
                <span className="tms-val">
                  {activeModalNode.node.id === 0
                    ? "The AI director initialized the empty 10-scene movie brief."
                    : `The AI tried placing "${formatLabel(activeModalNode.node.value)}" into Scene ${activeModalNode.node.scene}.`}
                </span>
              </div>

              <div className="tms-item">
                <span className="tms-label">Why It Tried This:</span>
                <span className="tms-val">
                  {activeModalNode.node.id === 0
                    ? "Every storyline starts from the empty specification defined by the producer."
                    : "The Least-Constraining-Value (LCV) heuristic selected this event as the most promising option to advance the narrative while leaving maximum freedom for subsequent scenes."}
                </span>
              </div>

              <div className="tms-item">
                <span className="tms-label">Rule / Constraint Result:</span>
                <span className="tms-val">
                  {activeModalNode.status === "rejected" ? (
                    <b className="bad">
                      ✗ Violated Constraint {activeModalNode.constraintId ?? ""}:{" "}
                      {activeModalNode.failReason || "Incompatible with prior story events."}
                    </b>
                  ) : activeModalNode.status === "dead_end" ? (
                    <b className="bad">
                      ✗ Dead End Detected by Forward Checking: Placing this scene left zero legal
                      options for a future scene slot.
                    </b>
                  ) : (
                    <b className="ok">
                      ✓ Satisfied all story constraints, character continuity, and progression rules
                      active at this stage.
                    </b>
                  )}
                </span>
              </div>

              <div className="tms-item">
                <span className="tms-label">What Happened Next:</span>
                <span className="tms-val">
                  {activeModalNode.status === "rejected" || activeModalNode.status === "dead_end" ? (
                    <>
                      The AI <b>backtracked</b> to decision point #
                      {activeModalNode.node.parent ?? 0} and attempted the next alternative value.
                    </>
                  ) : activeModalNode.status === "candidate" ? (
                    <>
                      All 10 scenes completed! The story was queued for 100-point heuristic scoring.
                    </>
                  ) : (
                    <>
                      The AI advanced forward to assign Scene {activeModalNode.node.scene + 1}.
                    </>
                  )}
                </span>
              </div>
            </div>

            {/* Technical Detail Section */}
            <div className="tree-modal-section technical-card">
              <div className="tms-title">TECHNICAL ALGORITHM DETAILS (VIVA / ACADEMIC)</div>
              <div className="tree-modal-grid">
                <div>
                  <span className="dim tiny">STATE ID</span>
                  <div className="mono small">#{activeModalNode.node.id}</div>
                </div>
                <div>
                  <span className="dim tiny">PARENT ID</span>
                  <div className="mono small">
                    {activeModalNode.node.parent != null
                      ? `#${activeModalNode.node.parent}`
                      : "None (Root)"}
                  </div>
                </div>
                <div>
                  <span className="dim tiny">DEPTH / SCENE</span>
                  <div className="mono small">
                    Depth {activeModalNode.node.depth} (Scene {activeModalNode.node.scene}/10)
                  </div>
                </div>
                <div>
                  <span className="dim tiny">STATUS</span>
                  <div className="mono small">{activeModalNode.status}</div>
                </div>
              </div>

              {/* Assignment Chain */}
              {activeModalNode.node.assignment && (
                <div style={{ marginTop: 12 }}>
                  <div className="dim tiny" style={{ marginBottom: 4 }}>
                    ASSIGNMENT CHAIN TO THIS NODE
                  </div>
                  <div className="tree-assignment-chain mono tiny">
                    {Object.entries(activeModalNode.node.assignment)
                      .sort(([a], [b]) => Number(a) - Number(b))
                      .map(([s, v]) => (
                        <span key={s} className="tac-item">
                          <span className="dim">s{s}:</span>
                          <b>{v}</b>
                        </span>
                      ))}
                  </div>
                </div>
              )}
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 16 }}>
              <button className="btn primary" onClick={() => setActiveModalNode(null)}>
                CLOSE
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
