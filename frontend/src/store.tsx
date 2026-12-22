// Global app state via React context.

import React, { createContext, useContext, useMemo, useState } from "react";
import type { ProducerRequest, RunResult, Meta, Knowledge } from "./types";

export type Page = "home" | "room" | "final" | "how";

export type Phase =
  | "brief"        // configuring the movie in the room
  | "directing"    // playing events live
  | "evaluating"   // candidates scored, awaiting reveal
  | "complete";    // final movie revealed

interface Store {
  page: Page;
  setPage: (p: Page) => void;
  meta: Meta | null;
  setMeta: (m: Meta) => void;
  kb: Knowledge | null;
  setKB: (k: Knowledge) => void;
  request: ProducerRequest;
  setRequest: (r: ProducerRequest) => void;
  runId: string | null;
  setRunId: (id: string) => void;
  result: RunResult | null;
  setResult: (r: RunResult | null) => void;
  unsat: boolean;
  setUnsat: (b: boolean) => void;
  phase: Phase;
  setPhase: (p: Phase) => void;
  runNo: number;
  reset: () => void;
}

const Ctx = createContext<Store | null>(null);

export const DEFAULT_REQUEST: ProducerRequest = {
  genre: "mystery",
  hero: "detective",
  goal: "find_missing_person",
  villain: "villain_organization",
  ending: "twist",
  complexity: "medium",
  constraints: [],
  algorithm: "backtracking",
};

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [page, setPage] = useState<Page>("home");
  const [meta, setMeta] = useState<Meta | null>(null);
  const [kb, setKB] = useState<Knowledge | null>(null);
  const [request, setRequest] = useState<ProducerRequest>(DEFAULT_REQUEST);
  const [runId, setRunIdState] = useState<string | null>(sessionStorage.getItem("runId"));
  const [result, setResult] = useState<RunResult | null>(null);
  const [unsat, setUnsat] = useState(false);
  const [phase, setPhase] = useState<Phase>("brief");
  const [runNo, setRunNo] = useState(1);

  const setRunId = (id: string) => {
    if (id) {
      sessionStorage.setItem("runId", id);
      setRunIdState(id);
    } else {
      sessionStorage.removeItem("runId");
      setRunIdState(null);
    }
  };

  const value = useMemo<Store>(
    () => ({
      page, setPage, meta, setMeta, kb, setKB, request, setRequest,
      runId, setRunId,
      result, setResult, unsat, setUnsat,
      phase, setPhase,
      runNo,
      reset: () => {
        setResult(null);
        setUnsat(false);
        setPhase("brief");
        setRunId("");
        setRunNo((n) => n + 1);
        setPage("room");
      },
    }),
    [page, meta, kb, request, runId, result, unsat, phase, runNo]
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("useStore outside provider");
  return s;
}
