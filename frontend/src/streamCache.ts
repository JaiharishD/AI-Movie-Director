// Session-level cache of the live algorithm event stream.
// Events captured here are the REAL events emitted by the backend run.

import { useEffect, useState } from "react";
import { fetchResult, streamEvents } from "./api";
import type { RunResult } from "./types";

export interface StreamEvent {
  seq: number;
  type: string;
  data: any;
}

const cache = new Map<string, StreamEvent[]>();
export let currentRunId: string | null = sessionStorage.getItem("runId");

/** Bumped whenever a stream finishes caching, so pages can re-read. */
export let streamVersion = 0;

export function setRunId(id: string) {
  currentRunId = id;
  sessionStorage.setItem("runId", id);
}

export function cachedEvents(runId: string | null): StreamEvent[] | null {
  if (!runId) return null;
  return cache.get(runId) ?? null;
}

export function cacheEvents(runId: string, events: StreamEvent[]) {
  cache.set(runId, events);
  streamVersion++;
}

/** Poll GET /run/{id} until the result is ready; returns result via state. */
export function useRunResult(): {
  result: RunResult | null;
  status: "idle" | "running" | "done" | "error" | "none";
  error?: string;
} {
  const [result, setResult] = useState<RunResult | null>(null);
  const [status, setStatus] = useState<"idle" | "running" | "done" | "error" | "none">("idle");
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    const runId = currentRunId;
    if (!runId) {
      setStatus("none");
      return;
    }
    let stop = false;
    const tick = async () => {
      try {
        const r = await fetchResult(runId);
        if (stop) return;
        if ((r as any).status === "running") {
          setStatus("running");
          setTimeout(tick, 400);
        } else if ((r as any).status === "done") {
          setResult(r as RunResult);
          setStatus("done");
        }
      } catch (e: any) {
        if (stop) return;
        setStatus("error");
        setError(String(e.message || e));
      }
    };
    tick();
    return () => {
      stop = true;
    };
  }, []);

  return { result, status, error };
}

/** Attach to the SSE stream of the current run (if it is still running). */
export function useLiveStream(enabled: boolean): StreamEvent[] {
  const [events, setEvents] = useState<StreamEvent[]>([]);
  useEffect(() => {
    if (!enabled || !currentRunId) return;
    const runId = currentRunId;
    const acc: StreamEvent[] = [];
    const stop = streamEvents(runId, {
      onEvent: (ev) => {
        acc.push(ev);
        setEvents([...acc]);
      },
      onDone: () => {
        cacheEvents(runId, acc);
      },
    });
    return stop;
  }, [enabled]);
  return events;
}
