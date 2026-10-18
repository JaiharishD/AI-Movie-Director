import { useEffect } from "react";
import { StoreProvider, useStore } from "./store";
import Home from "./pages/Home";
import How from "./pages/How";
import Room from "./pages/Room";
import FinalMovie from "./pages/FinalMovie";

function Shell() {
  const {
    page, setPage, result, setResult, setUnsat, setPhase,
    runId, meta, setMeta, kb, setKB, runNo,
  } = useStore();

  // Fetch metadata + knowledge base once.
  useEffect(() => {
    if (!meta) {
      fetch("/api/meta").then((r) => r.json()).then(setMeta).catch(() => {});
    }
    if (!kb) {
      fetch("/api/kb").then((r) => r.json()).then(setKB).catch(() => {});
    }
  }, [meta, kb, setMeta, setKB]);

  // Fetch the run result once per run (the SSE stream is consumed by Room).
  useEffect(() => {
    if (!runId) return;
    let stop = false;
    const tick = async () => {
      if (stop) return;
      try {
        const r = await fetch(`/api/run/${runId}`).then((x) => x.json());
        if (r?.status === "done") {
          if (r.result?.status === "ok") {
            // Phase transition is playback-driven (Room switches to evaluation
            // when the event replay finishes) so the user watches the full search.
            setResult(r.result);
          } else {
            setUnsat(true);
            setPhase("brief");
          }
          return;
        }
      } catch {
        /* backend restarting - keep polling */
      }
      if (!stop) setTimeout(tick, 500);
    };
    tick();
    return () => {
      stop = true;
    };
  }, [runId, setResult, setUnsat, setPhase]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand" onClick={() => setPage("home")}>
          <b>AI MOVIE DIRECTOR</b>
          <span>classical ai · control room</span>
        </div>
        <nav className="topnav">
          {([
            ["home", "Home"],
            ["room", "Director's Room"],
            ["final", "Final Movie"],
            ["how", "How It Works"],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              className={page === id ? "on" : ""}
              disabled={id === "final" && !result}
              onClick={() => setPage(id)}
            >
              {label}
            </button>
          ))}
        </nav>
      </header>
      <main className={page === "room" ? "main full" : "main"}>
        {page === "home" && <Home />}
        {page === "how" && <How />}
        {page === "room" && <Room key={runNo} />}
        {page === "final" && <FinalMovie />}
      </main>
      <footer className="foot">
        DETERMINISTIC CLASSICAL AI — CSP · BACKTRACKING · FORWARD CHECKING · FORWARD-CHAINING RULES ·
        HEURISTIC EVALUATION — NO GENERATIVE AI
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <StoreProvider>
      <Shell />
    </StoreProvider>
  );
}
