import React, { useMemo, useState, useRef, useEffect, useCallback } from "react";
import type { SearchNode, StreamEvent } from "../types-extra";

const NODE_WIDTH = 138;
const NODE_HEIGHT = 54;
const ROW_GAP = 56;
const H_GAP = 22;
const MIN_ZOOM = 0.12;
const MAX_ZOOM = 3.0;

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
  candidateLeaves?: Map<string, number>;
  allCandidateNodeIds?: Set<number>;
  candidatePathMap?: Map<number, string>;
  activeNodeId?: number | null;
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
  isCandidatePath: boolean;
  candidateLabel?: string;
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
  const minimapRef = useRef<SVGSVGElement>(null);

  // Unified camera transform state + real-time ref to prevent stale closures during rapid wheel events
  const [transform, setTransform] = useState({ pan: { x: 40, y: 30 }, zoom: 1 });
  const transformRef = useRef(transform);

  // Auto-follow mode: automatically keeps active search frontier in view.
  // Pauses ONLY when user actively drags canvas or scrolls wheel.
  const [isAutoFollowing, setIsAutoFollowing] = useState(true);

  // Panning with Pointer Events (guarantees global drag capture even if cursor leaves container)
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const panStartRef = useRef({ x: 0, y: 0 });
  const hasMovedRef = useRef(false);

  // Radar / Minimap state (enabled by default)
  const [showMinimap, setShowMinimap] = useState(true);
  const [isMinimapDragging, setIsMinimapDragging] = useState(false);

  // Filter toggles
  const [showCurrentPathOnly, setShowCurrentPathOnly] = useState(false);
  const [showRejected, setShowRejected] = useState(true);

  // Selected node modal state
  const [activeModalNode, setActiveModalNode] = useState<{
    node: SearchNode;
    status: string;
    failReason?: string;
    constraintId?: string | null;
    isFinal: boolean;
    isCurrent: boolean;
  } | null>(null);

  const applyTransform = useCallback((newZoom: number, newPan: { x: number; y: number }) => {
    const clampedZoom = Math.min(Math.max(newZoom, MIN_ZOOM), MAX_ZOOM);
    const next = { zoom: clampedZoom, pan: newPan };
    transformRef.current = next;
    setTransform(next);
  }, []);

  const currentPathSet = useMemo(
    () => new Set(view.currentPath.map((p) => p.nodeId)),
    [view.currentPath]
  );
  const finalPathSet = useMemo(() => new Set(view.finalPath), [view.finalPath]);

  const allCandidateNodeIds = useMemo(
    () => view.allCandidateNodeIds ?? new Set<number>(),
    [view.allCandidateNodeIds]
  );

  const candidateLeavesMap = useMemo(
    () => view.candidateLeaves ?? new Map<string, number>(),
    [view.candidateLeaves]
  );

  // Deepest active node = true live search frontier (even during backtracks)
  const activeTipId = useMemo(() => {
    if (view.activeNodeId != null) return view.activeNodeId;
    if (view.currentPath.length > 0) return view.currentPath[view.currentPath.length - 1].nodeId;
    return 0;
  }, [view.activeNodeId, view.currentPath]);

  // Deepest winner node = chosen candidate cut leaf
  const winningNodeId = useMemo(() => {
    if (view.finalPath.length === 0) return null;
    return view.finalPath[view.finalPath.length - 1];
  }, [view.finalPath]);

  const abandonedTipId = view.lastBacktrack?.from ?? null;
  const decisionPointId = view.lastBacktrack?.to ?? null;

  // -------------------------------------------------------------
  // 1. Build the tidy tree layout & compute bounds
  // -------------------------------------------------------------
  const { layoutNodes, edges, bounds, maxDepth } = useMemo(() => {
    const rawNodes = view.nodes;
    if (rawNodes.size === 0) {
      return {
        layoutNodes: [],
        edges: [],
        bounds: { minX: 0, maxX: 400, minY: 0, maxY: 300, width: 400, height: 300 },
        maxDepth: 0,
      };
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

      // Determine candidate label if this node is a candidate leaf or branch
      let candLabel: string | undefined = undefined;
      for (const [lbl, leaf] of candidateLeavesMap) {
        if (leaf === id) {
          candLabel = lbl;
          break;
        }
      }
      if (!candLabel && view.candidatePathMap?.has(id)) {
        candLabel = view.candidatePathMap.get(id);
      }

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
        isCandidatePath: allCandidateNodeIds.has(id),
        candidateLabel: candLabel,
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
      return {
        layoutNodes: [],
        edges: [],
        bounds: { minX: 0, maxX: 400, minY: 0, maxY: 300, width: 400, height: 300 },
        maxDepth: 0,
      };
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
      isCandidate: boolean;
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
        const isCandidate = n.isCandidatePath && c.isCandidatePath;
        const isAbandoned = n.isAbandonedTip || c.isAbandonedTip;
        edgeList.push({
          id: `${n.id}->${c.id}`,
          from: n,
          to: c,
          isFinal,
          isCurrent,
          isCandidate,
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
    allCandidateNodeIds,
    candidateLeavesMap,
    view.candidatePathMap,
    activeTipId,
    abandonedTipId,
    decisionPointId,
  ]);

  // -------------------------------------------------------------
  // 2. Camera framing & Smart Focus actions
  // -------------------------------------------------------------

  // Fit entire explored tree in view
  const handleFitToView = useCallback(() => {
    setIsAutoFollowing(false);
    const el = containerRef.current;
    if (!el || bounds.width <= 0 || bounds.height <= 0) return;
    const cw = el.clientWidth;
    const ch = el.clientHeight;
    if (cw <= 0 || ch <= 0) return;

    const scaleX = (cw - 40) / bounds.width;
    const scaleY = (ch - 80) / bounds.height;
    const nextZoom = Math.min(Math.max(Math.min(scaleX, scaleY), MIN_ZOOM), 1.25);

    const nextPanX = (cw - (bounds.maxX - bounds.minX) * nextZoom) / 2 - bounds.minX * nextZoom;
    const nextPanY = 24 - bounds.minY * nextZoom;

    applyTransform(nextZoom, { x: nextPanX, y: nextPanY });
  }, [bounds, applyTransform]);

  // Fit storyline backbone: frames ONLY the single movie storyline (winner cut if chosen,
  // or active search chain if directing) centered from Scene 0/1 down to Scene 10!
  const handleFitStoryline = useCallback(() => {
    setIsAutoFollowing(false);
    const el = containerRef.current;
    if (!el || layoutNodes.length === 0) return;
    const cw = el.clientWidth;
    const ch = el.clientHeight;
    if (cw <= 0 || ch <= 0) return;

    // Isolate target nodes: final winning path if chosen, otherwise active search path
    let targetNodes: LayoutNode[] = [];
    if (finalPathSet.size > 0) {
      targetNodes = layoutNodes.filter((n) => finalPathSet.has(n.id));
    } else if (currentPathSet.size > 0) {
      targetNodes = layoutNodes.filter((n) => currentPathSet.has(n.id));
    }

    if (targetNodes.length === 0) {
      handleFitToView();
      return;
    }

    // Exact bounding box of this single storyline path
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const n of targetNodes) {
      const halfW = NODE_WIDTH / 2;
      if (n.x - halfW < minX) minX = n.x - halfW;
      if (n.x + halfW > maxX) maxX = n.x + halfW;
      if (n.y < minY) minY = n.y;
      if (n.y + NODE_HEIGHT > maxY) maxY = n.y + NODE_HEIGHT;
    }

    const pathW = Math.max(maxX - minX, NODE_WIDTH) + 80;
    const pathH = (maxY - minY) + 80;
    const centerX = (minX + maxX) / 2;

    const scaleY = (ch - 80) / pathH;
    const scaleX = (cw - 80) / pathW;
    const targetZoom = Math.min(Math.max(Math.min(scaleX, scaleY), 0.45), 0.95);

    const nextPanX = cw / 2 - centerX * targetZoom;
    const nextPanY = 32 - minY * targetZoom;

    applyTransform(targetZoom, { x: nextPanX, y: nextPanY });
  }, [layoutNodes, finalPathSet, currentPathSet, handleFitToView, applyTransform]);

  // Focus directly on a specific node (centered at 100% zoom or custom zoom)
  const focusOnNode = useCallback(
    (nodeId: number | null, targetZoom: number = 1.0) => {
      if (nodeId == null) return;
      const target = layoutNodes.find((n) => n.id === nodeId);
      const el = containerRef.current;
      if (!target || !el) return;

      const cw = el.clientWidth;
      const ch = el.clientHeight;
      const nextPanX = cw / 2 - target.x * targetZoom;
      const nextPanY = ch / 2 - (target.y + NODE_HEIGHT / 2) * targetZoom;

      applyTransform(targetZoom, { x: nextPanX, y: nextPanY });
    },
    [layoutNodes, applyTransform]
  );

  // Zoom centered on the viewport center (avoids zooming to top-left static point)
  const zoomAtCenter = useCallback(
    (multiplier: number) => {
      setIsAutoFollowing(false);
      const el = containerRef.current;
      if (!el) return;
      const cx = el.clientWidth / 2;
      const cy = el.clientHeight / 2;
      const { zoom: curZ, pan: curP } = transformRef.current;
      const nextZ = Math.min(Math.max(curZ * multiplier, MIN_ZOOM), MAX_ZOOM);
      const nextPanX = cx - (cx - curP.x) * (nextZ / curZ);
      const nextPanY = cy - (cy - curP.y) * (nextZ / curZ);
      applyTransform(nextZ, { x: nextPanX, y: nextPanY });
    },
    [applyTransform]
  );

  // Set explicit zoom level centered on viewport
  const setZoomLevel = useCallback(
    (targetZoom: number) => {
      setIsAutoFollowing(false);
      const el = containerRef.current;
      if (!el) return;
      const cx = el.clientWidth / 2;
      const cy = el.clientHeight / 2;
      const { zoom: curZ, pan: curP } = transformRef.current;
      const nextZ = Math.min(Math.max(targetZoom, MIN_ZOOM), MAX_ZOOM);
      const nextPanX = cx - (cx - curP.x) * (nextZ / curZ);
      const nextPanY = cy - (cy - curP.y) * (nextZ / curZ);
      applyTransform(nextZ, { x: nextPanX, y: nextPanY });
    },
    [applyTransform]
  );

  // -------------------------------------------------------------
  // 3. Auto-fit on initial run start
  // -------------------------------------------------------------
  const hasAutoFittedRef = useRef(false);
  const prevPhaseRef = useRef(phase);
  useEffect(() => {
    if (prevPhaseRef.current !== phase && phase === "directing") {
      setIsAutoFollowing(true);
      hasAutoFittedRef.current = false;
    }
    prevPhaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    if (!hasAutoFittedRef.current && layoutNodes.length > 0) {
      hasAutoFittedRef.current = true;
      handleFitStoryline();
    }
  }, [layoutNodes.length, handleFitStoryline]);

  // -------------------------------------------------------------
  // 4. Reliable Auto-Follow of the active search frontier
  // Follows activeTipId on every event, including backtracking!
  // -------------------------------------------------------------
  useEffect(() => {
    if (!isAutoFollowing || activeTipId == null) return;
    const activeNode = layoutNodes.find((n) => n.id === activeTipId);
    const el = containerRef.current;
    if (!activeNode || !el) return;

    const curZ = transformRef.current.zoom;
    const targetPanX = el.clientWidth / 2 - activeNode.x * curZ;
    const targetPanY = el.clientHeight / 2 - (activeNode.y + NODE_HEIGHT / 2) * curZ;

    applyTransform(curZ, { x: targetPanX, y: targetPanY });
  }, [activeTipId, isAutoFollowing, layoutNodes, applyTransform]);

  // -------------------------------------------------------------
  // 5. Native non-passive Wheel listener (Cursor-anchored zooming)
  // -------------------------------------------------------------
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();

      // User initiated manual zoom -> pause auto-follow
      setIsAutoFollowing(false);

      const rect = el.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;

      const { zoom: curZ, pan: curP } = transformRef.current;
      const factor = e.deltaY < 0 ? 1.13 : 0.88;
      const nextZ = Math.min(Math.max(curZ * factor, MIN_ZOOM), MAX_ZOOM);

      // Keep point directly under mouse cursor invariant
      const nextPanX = mouseX - (mouseX - curP.x) * (nextZ / curZ);
      const nextPanY = mouseY - (mouseY - curP.y) * (nextZ / curZ);

      applyTransform(nextZ, { x: nextPanX, y: nextPanY });
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [applyTransform]);

  // -------------------------------------------------------------
  // 6. Global Pointer Dragging (Buttery smooth, never drops)
  // -------------------------------------------------------------
  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    hasMovedRef.current = false;

    const target = e.currentTarget as HTMLElement;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {}

    setIsDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    panStartRef.current = { ...transformRef.current.pan };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!isDragging) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    if (Math.hypot(dx, dy) > 5) {
      hasMovedRef.current = true;
      // Pause auto-follow ONLY when user actually drags/pans
      setIsAutoFollowing(false);
    }
    applyTransform(transformRef.current.zoom, {
      x: panStartRef.current.x + dx,
      y: panStartRef.current.y + dy,
    });
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (isDragging) {
      const target = e.currentTarget as HTMLElement;
      try {
        target.releasePointerCapture(e.pointerId);
      } catch {}
      setIsDragging(false);
    }
  };

  // Node Click vs Drag filter
  const handleNodeClick = (n: LayoutNode, e: React.MouseEvent) => {
    if (hasMovedRef.current) return;
    e.stopPropagation();
    setActiveModalNode({
      node: n.node,
      status: n.status,
      failReason: n.failReason,
      constraintId: n.constraintId,
      isFinal: n.isFinalPath,
      isCurrent: n.isCurrentPath,
    });
    onInspectNode?.({
      seq: n.id,
      type: "STATE_CREATED",
      data: { node: n.node, constraints: view.constraints ?? [] },
    });
  };

  // Double Click any node: Center and zoom in directly onto it
  const handleNodeDoubleClick = (n: LayoutNode, e: React.MouseEvent) => {
    e.stopPropagation();
    setIsAutoFollowing(false);
    focusOnNode(n.id, 1.1);
  };

  // -------------------------------------------------------------
  // 7. Radar Minimap interaction
  // -------------------------------------------------------------
  const jumpToMinimapPoint = useCallback(
    (clientX: number, clientY: number) => {
      const el = containerRef.current;
      const mm = minimapRef.current;
      if (!el || !mm) return;

      const rect = mm.getBoundingClientRect();
      const mx = Math.max(0, Math.min(rect.width, clientX - rect.left));
      const my = Math.max(0, Math.min(rect.height, clientY - rect.top));

      const boundsW = Math.max(bounds.maxX - bounds.minX, 100);
      const boundsH = Math.max(bounds.maxY - bounds.minY, 100);
      const mmScale = Math.min((rect.width - 16) / boundsW, (rect.height - 16) / boundsH);
      const offsetX = 8 + (rect.width - 16 - boundsW * mmScale) / 2;
      const offsetY = 8 + (rect.height - 16 - boundsH * mmScale) / 2;

      const targetTreeX = bounds.minX + (mx - offsetX) / mmScale;
      const targetTreeY = bounds.minY + (my - offsetY) / mmScale;

      const curZ = transformRef.current.zoom;
      const nextPanX = el.clientWidth / 2 - targetTreeX * curZ;
      const nextPanY = el.clientHeight / 2 - targetTreeY * curZ;

      applyTransform(curZ, { x: nextPanX, y: nextPanY });
    },
    [bounds, applyTransform]
  );

  const handleMinimapPointerDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    setIsAutoFollowing(false);
    const target = e.currentTarget as HTMLElement;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {}
    setIsMinimapDragging(true);
    jumpToMinimapPoint(e.clientX, e.clientY);
  };

  const handleMinimapPointerMove = (e: React.PointerEvent) => {
    if (!isMinimapDragging) return;
    e.stopPropagation();
    jumpToMinimapPoint(e.clientX, e.clientY);
  };

  const handleMinimapPointerUp = (e: React.PointerEvent) => {
    if (isMinimapDragging) {
      const target = e.currentTarget as HTMLElement;
      try {
        target.releasePointerCapture(e.pointerId);
      } catch {}
      setIsMinimapDragging(false);
    }
  };

  // -------------------------------------------------------------
  // 8. Keyboard Navigation
  // -------------------------------------------------------------
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") return;

      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        zoomAtCenter(1.22);
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        zoomAtCenter(1 / 1.22);
      } else if (e.key === "0") {
        e.preventDefault();
        handleFitToView();
      } else if (e.key === "9") {
        e.preventDefault();
        handleFitStoryline();
      } else if (e.key === "1") {
        e.preventDefault();
        setZoomLevel(1.0);
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        setShowMinimap((prev) => !prev);
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        setIsAutoFollowing(true);
        if (activeTipId != null) {
          focusOnNode(activeTipId, 1.0);
        }
      } else if (e.key === "w" || e.key === "W") {
        e.preventDefault();
        if (winningNodeId != null) {
          focusOnNode(winningNodeId, 1.0);
        }
      } else if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        e.preventDefault();
        setIsAutoFollowing(false);
        const step = 70;
        const { zoom: curZ, pan: curP } = transformRef.current;
        const dx = e.key === "ArrowLeft" ? step : e.key === "ArrowRight" ? -step : 0;
        const dy = e.key === "ArrowUp" ? step : e.key === "ArrowDown" ? -step : 0;
        applyTransform(curZ, { x: curP.x + dx, y: curP.y + dy });
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    zoomAtCenter,
    handleFitToView,
    handleFitStoryline,
    setZoomLevel,
    focusOnNode,
    activeTipId,
    winningNodeId,
    applyTransform,
  ]);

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
          Click <b>DIRECT MOVIE</b> to watch the decision tree branch, test rules, reject conflicts, and backtrack.
        </div>
      </div>
    );
  }

  // Minimap coordinate calculations
  const mmW = 175;
  const mmH = 86;
  const boundsW = Math.max(bounds.maxX - bounds.minX, 100);
  const boundsH = Math.max(bounds.maxY - bounds.minY, 100);
  const mmScale = Math.min((mmW - 16) / boundsW, (mmH - 16) / boundsH);
  const mmOffsetX = 8 + (mmW - 16 - boundsW * mmScale) / 2;
  const mmOffsetY = 8 + (mmH - 16 - boundsH * mmScale) / 2;

  const containerW = containerRef.current?.clientWidth ?? 800;
  const containerH = containerRef.current?.clientHeight ?? 520;
  const viewTreeLeft = -transform.pan.x / transform.zoom;
  const viewTreeTop = -transform.pan.y / transform.zoom;
  const viewTreeW = containerW / transform.zoom;
  const viewTreeH = containerH / transform.zoom;

  const vfX = mmOffsetX + (viewTreeLeft - bounds.minX) * mmScale;
  const vfY = mmOffsetY + (viewTreeTop - bounds.minY) * mmScale;
  const vfW = viewTreeW * mmScale;
  const vfH = viewTreeH * mmScale;

  return (
    <div className="search-tree-wrapper">
      {/* ---------- Clean, Spacious Top Toolbar (Framing & Filters) ---------- */}
      <div className="tree-toolbar">
        <div className="tree-toolbar-left">
          <button
            className="btn tree-tool-btn"
            onClick={handleFitToView}
            title="Fit entire explored tree into view (Shortcut: 0)"
          >
            FIT ALL
          </button>

          <button
            className={`btn tree-tool-btn ${activeTipId != null ? "" : "disabled"}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => {
              setIsAutoFollowing(true);
              if (activeTipId != null) {
                focusOnNode(activeTipId, 1.0);
              }
            }}
            title="Center on active search frontier (Shortcut: F)"
          >
            ACTIVE TIP
          </button>

          {winningNodeId != null && (
            <button
              className="btn tree-tool-btn tree-btn-gold"
              onClick={() => focusOnNode(winningNodeId, 1.0)}
              title="Center on winning movie cut (Shortcut: W)"
            >
              WINNER
            </button>
          )}
        </div>

        <div className="tree-toolbar-right">
          <button
            className={`btn tree-tool-btn tree-follow-btn ${isAutoFollowing ? "tree-follow-active" : ""}`}
            onClick={() => {
              const next = !isAutoFollowing;
              setIsAutoFollowing(next);
              if (next && activeTipId != null) {
                focusOnNode(activeTipId, transformRef.current.zoom);
              }
            }}
            title="Toggle camera tracking of active search tip (Shortcut: F)"
          >
            <span className={`tree-follow-dot ${isAutoFollowing ? "pulse" : ""}`} />
            <span>AUTO-FOLLOW: {isAutoFollowing ? "ON" : "PAUSED"}</span>
          </button>

          <div className="tree-toolbar-divider" />

          <label
            className={`tree-toggle ${showCurrentPathOnly ? "tree-toggle-on" : ""}`}
            title="Show only valid candidate and active paths (hide dead ends)"
          >
            <input
              type="checkbox"
              checked={showCurrentPathOnly}
              onChange={(e) => setShowCurrentPathOnly(e.target.checked)}
            />
            <span>Path Only</span>
          </label>

          <label
            className={`tree-toggle ${showRejected ? "tree-toggle-on" : ""}`}
            title="Toggle visibility of rejected branches"
          >
            <input
              type="checkbox"
              checked={showRejected}
              onChange={(e) => {
                setShowRejected(e.target.checked);
                setTimeout(() => handleFitStoryline(), 60);
              }}
            />
            <span>Rejected ({view.stats?.states_rejected ?? 0})</span>
          </label>
        </div>
      </div>

      {/* ---------- Backtrack notification banner ---------- */}
      {view.lastBacktrack && (
        <div className="tree-backtrack-banner">
          <div className="tb-badge">BACKTRACK</div>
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

      {/* ---------- SVG Canvas Container with Global Pointer Tracking ---------- */}
      <div
        ref={containerRef}
        className={`tree-canvas-container ${isDragging ? "dragging" : ""}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        style={{ touchAction: "none" }}
      >
        {/* Floating chip when user freely moved camera during directing */}
        {!isAutoFollowing && (
          <div
            className="tree-floating-follow-chip"
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => {
              setIsAutoFollowing(true);
              if (activeTipId != null) {
                focusOnNode(activeTipId, transformRef.current.zoom);
              }
            }}
            title="Click to resume camera tracking of live director"
          >
            <span className="tfc-indicator pulse" />
            <span className="tfc-text">Auto-follow paused (free camera)</span>
            <button
              className="tfc-resume-btn"
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setIsAutoFollowing(true);
                if (activeTipId != null) {
                  focusOnNode(activeTipId, transformRef.current.zoom);
                }
              }}
            >
              RESUME
            </button>
          </div>
        )}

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
              id="arrow-green"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#7fa66a" />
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

          <g transform={`translate(${transform.pan.x}, ${transform.pan.y}) scale(${transform.zoom})`}>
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
                // Winner (e.g. Candidate C) -> Glowing Gold
                strokeColor = "#d4af6a";
                strokeWidth = 3;
                marker = "url(#arrow-gold)";
                opacity = 1;
              } else if (e.isCandidate) {
                // Any other Candidate (A, B, D) -> Crisp Emerald Green
                strokeColor = "#7fa66a";
                strokeWidth = 2.2;
                marker = "url(#arrow-green)";
                opacity = 0.95;
              } else if (e.isCurrent) {
                // Active Search Frontier -> Amber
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

              // When "Path Only" is checked: keep Winner, ALL Candidates, and Current Path visible!
              if (showCurrentPathOnly && !e.isCurrent && !e.isFinal && !e.isCandidate) {
                opacity = 0.12;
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
              const isCandidateLeaf = n.status === "candidate";
              const isFinal = n.isFinalPath;
              const isCandidate = n.isCandidatePath;
              const isCurrent = n.isCurrentPath;
              const isActiveTip = n.isActiveTip;
              const isDecisionPoint = n.isDecisionPoint;

              let nodeOpacity = 1;
              if (showCurrentPathOnly && !isCurrent && !isFinal && !isCandidate) {
                nodeOpacity = 0.18;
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
                fill = "rgba(212, 175, 106, 0.15)";
                textHeader = "var(--gold)";
                textTitle = "var(--ivory)";
                badgeText = isCandidateLeaf ? "WINNER CUT" : "WINNER PATH";
                badgeColor = "var(--gold)";
              } else if (isCandidateLeaf) {
                stroke = "var(--green)";
                fill = "rgba(127, 166, 106, 0.18)";
                textHeader = "var(--green)";
                textTitle = "var(--ivory)";
                badgeText = n.candidateLabel ? `CANDIDATE ${n.candidateLabel}` : "CANDIDATE";
                badgeColor = "var(--green)";
              } else if (isCandidate) {
                stroke = "rgba(127, 166, 106, 0.7)";
                fill = "rgba(127, 166, 106, 0.08)";
                textHeader = "var(--green)";
                badgeText = n.candidateLabel ? `CANDIDATE ${n.candidateLabel}` : "CANDIDATE";
                badgeColor = "var(--green)";
              } else if (isActiveTip) {
                stroke = "var(--amber)";
                fill = "rgba(232, 163, 61, 0.18)";
                textHeader = "var(--amber)";
                badgeText = "ACTIVE";
                badgeColor = "var(--amber)";
              } else if (isRejected) {
                stroke = "var(--red)";
                fill = "rgba(163, 68, 72, 0.16)";
                textHeader = "var(--red)";
                textTitle = "var(--muted)";
                badgeText = n.constraintId ? n.constraintId : "REJECTED";
                badgeColor = "var(--red)";
              } else if (isDecisionPoint) {
                stroke = "var(--amber)";
                fill = "var(--surface2)";
                textHeader = "var(--amber)";
                badgeText = "BACKTRACK";
                badgeColor = "var(--amber)";
              } else if (isCurrent) {
                stroke = "var(--amber)";
                fill = "var(--surface2)";
                textHeader = "var(--amber)";
                badgeText = "ACTIVE PATH";
                badgeColor = "var(--amber)";
              } else if (n.status === "exhausted") {
                stroke = "var(--line)";
                fill = "var(--bg2)";
                textHeader = "var(--dim)";
                badgeText = "EXHAUSTED";
                badgeColor = "var(--dim)";
              } else {
                stroke = "var(--line2)";
                fill = "var(--surface)";
                badgeText = "VALID";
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
                  onDoubleClick={(e) => handleNodeDoubleClick(n, e)}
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
                    strokeWidth={isFinal ? 2.5 : isActiveTip ? 2 : isCandidate ? 1.8 : 1.2}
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
                    {isRoot ? "ROOT #0" : `SC ${String(n.scene).padStart(2, "0")} #${n.id}`}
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
                      : isCandidateLeaf
                      ? "Complete Story"
                      : isCandidate
                      ? `Candidate ${n.candidateLabel ?? ""}`
                      : isDecisionPoint
                      ? "Decision Point"
                      : `depth ${n.depth}`}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>

        {/* ---------- Interactive Radar Minimap (Floats inside canvas) ---------- */}
        {showMinimap && layoutNodes.length > 0 && (
          <div
            className="tree-minimap-container"
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="tree-minimap-header">
              <span>NAV RADAR</span>
              <button
                className="tree-minimap-close"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setShowMinimap(false);
                }}
                title="Hide Radar"
              >
                ✕
              </button>
            </div>
            <svg
              ref={minimapRef}
              className="tree-minimap-canvas"
              viewBox={`0 0 ${mmW} ${mmH}`}
              onPointerDown={handleMinimapPointerDown}
              onPointerMove={handleMinimapPointerMove}
              onPointerUp={handleMinimapPointerUp}
              onPointerCancel={handleMinimapPointerUp}
            >
              {/* Simplified minimap edges */}
              {edges.map((e) => {
                const x1 = mmOffsetX + (e.from.x - bounds.minX) * mmScale;
                const y1 = mmOffsetY + (e.from.y + NODE_HEIGHT / 2 - bounds.minY) * mmScale;
                const x2 = mmOffsetX + (e.to.x - bounds.minX) * mmScale;
                const y2 = mmOffsetY + (e.to.y + NODE_HEIGHT / 2 - bounds.minY) * mmScale;
                const color = e.isFinal
                  ? "#d4af6a"
                  : e.isCandidate
                  ? "#7fa66a"
                  : e.isCurrent
                  ? "#e8a33d"
                  : e.isAbandoned
                  ? "#a34448"
                  : "#2d261e";
                return (
                  <line
                    key={`mm-e-${e.id}`}
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke={color}
                    strokeWidth={e.isFinal || e.isCandidate || e.isCurrent ? 1.5 : 0.8}
                    opacity={e.isFinal || e.isCandidate || e.isCurrent ? 1 : 0.4}
                  />
                );
              })}

              {/* Simplified minimap node dots */}
              {layoutNodes.map((n) => {
                const nx = mmOffsetX + (n.x - bounds.minX) * mmScale;
                const ny = mmOffsetY + (n.y + NODE_HEIGHT / 2 - bounds.minY) * mmScale;
                const isFinal = n.isFinalPath;
                const isCurrent = n.isCurrentPath;
                const isCand = n.status === "candidate" || n.isCandidatePath;
                const isRej = n.status === "rejected" || n.status === "dead_end";

                const dotFill = isFinal
                  ? "#d4af6a"
                  : isCand
                  ? "#7fa66a"
                  : isCurrent
                  ? "#e8a33d"
                  : isRej
                  ? "#a34448"
                  : "#554c3e";

                const r = isFinal || isCand ? 2.8 : isCurrent ? 2.4 : isRej ? 1.4 : 1.8;

                return <circle key={`mm-n-${n.id}`} cx={nx} cy={ny} r={r} fill={dotFill} />;
              })}

              {/* Viewfinder camera rectangle */}
              <rect
                className="tree-minimap-viewfinder"
                x={vfX}
                y={vfY}
                width={Math.max(12, vfW)}
                height={Math.max(8, vfH)}
              />
            </svg>
          </div>
        )}
      </div>

      {/* ---------- Dedicated Bottom Control Panel (Stats + Zoom Dock + Radar) ---------- */}
      <div
        className="tree-bottom-bar"
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="tree-bottom-left">
          <span>
            <b>Explored:</b> {layoutNodes.length} states
          </span>
          <span className="tso-sep">·</span>
          <span>
            <b>Depth:</b> Scene {maxDepth}/10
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
                <b>Winner:</b> Candidate {view.selected.label} ({view.selected.score}/100)
              </span>
            </>
          )}
        </div>

        <div className="tree-bottom-right">
          <button
            className="btn tree-tool-btn"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => zoomAtCenter(1 / 1.25)}
            title="Zoom Out (Shortcut: -)"
          >
            －
          </button>

          <span
            className="tree-zoom-display"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setZoomLevel(1.0)}
            title="Current Zoom level — click to reset to 100% (Shortcut: 1)"
          >
            {Math.round(transform.zoom * 100)}%
          </span>

          <button
            className="btn tree-tool-btn"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => zoomAtCenter(1.25)}
            title="Zoom In (Shortcut: +)"
          >
            ＋
          </button>

          <button
            className="btn tree-tool-btn"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setZoomLevel(1.0)}
            title="Reset Zoom to 100% (Shortcut: 1)"
          >
            1:1
          </button>

          <div className="tree-toolbar-divider" />

          <button
            className={`btn tree-tool-btn ${showMinimap ? "tree-btn-active" : ""}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setShowMinimap((prev) => !prev);
            }}
            title="Toggle Radar Minimap (Shortcut: R)"
          >
            RADAR
          </button>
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
