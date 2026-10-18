// API client for the AI Movie Director backend.

import type { Meta, Knowledge, RunResult, ProducerRequest } from "./types";

// Same-origin API: the Vite dev server proxies /api to the FastAPI backend
// (see vite.config.ts), so no hardcoded host/port and no CORS issues.
export const API_BASE = "";

async function j<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      detail = body.detail ?? JSON.stringify(body);
    } catch {
      /* keep statusText */
    }
    throw new Error(`API ${res.status}: ${detail}`);
  }
  return res.json() as Promise<T>;
}

export function fetchMeta(): Promise<Meta> {
  return fetch(`${API_BASE}/api/meta`).then((r) => j<Meta>(r));
}

export function fetchKB(): Promise<Knowledge> {
  return fetch(`${API_BASE}/api/kb`).then((r) => j<Knowledge>(r));
}

export async function startRun(req: ProducerRequest): Promise<string> {
  const res = await fetch(`${API_BASE}/api/direct`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  const body = await j<{ run_id: string }>(res);
  return body.run_id;
}

export async function fetchResult(runId: string): Promise<RunResult | { status: string }> {
  const res = await fetch(`${API_BASE}/api/run/${runId}`);
  return j<RunResult | { status: string }>(res);
}

export async function fetchComparison(runId: string, algorithm: "bfs" | "dfs") {
  const res = await fetch(`${API_BASE}/api/compare/${runId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ algorithm }),
  });
  return j<Record<string, ComparisonEntry>>(res);
}

export interface ComparisonEntry {
  algorithm: string;
  states_generated: number;
  states_evaluated: number;
  states_rejected: number;
  valid_candidates: number;
  max_depth: number;
  elapsed_seconds: number;
  first_candidate: { scene: number; label: string }[] | null;
}

export interface StreamHandlers {
  onEvent: (ev: { seq: number; type: string; data: any }) => void;
  onDone: () => void;
  onError?: (err: Error) => void;
}

// Server-Sent Events consumer for the live search stream.
export function streamEvents(runId: string, h: StreamHandlers): () => void {
  const es = new EventSource(`${API_BASE}/api/run/${runId}/events`);
  const KNOWN = new Set([
    "SEARCH_STARTED", "STATE_CREATED", "CONSTRAINT_PASSED",
    "CONSTRAINT_FAILED", "BACKTRACK_STARTED", "BACKTRACK_COMPLETED", "CANDIDATE_COMPLETED",
    "HEURISTIC_EVALUATION_STARTED", "SCORE_CALCULATED", "CANDIDATE_SELECTED",
    "FINAL_STORY_GENERATED", "ANALYSIS_COMPLETE", "KB_BUILT", "SEARCH_COMPLETED",
    "SEARCH_EXHAUSTED", "DONE",
  ]);
  es.onmessage = (m) => {
    try {
      const parsed = JSON.parse(m.data);
      if (parsed && parsed.type) h.onEvent(parsed);
    } catch {
      /* ignore malformed frame */
    }
  };
  // Also honor backend namespaced event messages (e.g. type sent as the SSE event name).
  for (const t of KNOWN) {
    es.addEventListener(t, (m: MessageEvent) => {
      if (t === "DONE") {
        es.close();
        h.onDone();
        return;
      }
      try {
        const parsed = JSON.parse((m as MessageEvent).data);
        if (parsed && parsed.type) h.onEvent(parsed);
      } catch {
        /* ignore */
      }
    });
  }
  es.onerror = () => {
    // SSE ends when the server closes the stream after DONE.
    es.close();
    h.onDone();
  };
  return () => es.close();
}
