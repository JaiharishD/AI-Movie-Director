import { useState } from "react";
import { useStore } from "../store";
import { fetchComparison, type ComparisonEntry } from "../api";
import { currentRunId } from "../streamCache";

export default function Inspector({ onClose }: { onClose: () => void }) {
  const { result, kb } = useStore();
  const [tab, setTab] = useState<"problem" | "constraints" | "rules" | "report" | "compare">("problem");
  const [comp, setComp] = useState<Record<string, ComparisonEntry> | null>(null);
  const [compBusy, setCompBusy] = useState(false);

  const tabs: [typeof tab, string][] = [
    ["problem", "CSP"],
    ["constraints", "Constraints"],
    ["rules", "Rules"],
    ["report", "Report"],
    ["compare", "BFS/DFS"],
  ];

  return (
    <div className="drawer">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
        <h2 className="serif">TECHNICAL INSPECTOR</h2>
        <button className="btn drawer-close-btn" onClick={onClose}>CLOSE ✕</button>
      </div>
      <div className="opts" style={{ marginBottom: 16 }}>
        {tabs.map(([id, label]) => (
          <button key={id} className={`opt ${tab === id ? "opt-on" : ""}`} onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>

      {tab === "problem" && result && (
        <>
          <div className="drawer-section">
            <h3 className="serif">Constraint Satisfaction Problem</h3>
            <p className="small muted">
              Variables: {result.csp.variables.length} scene slots · Domain sizes per scene:
            </p>
            <div className="mono tiny muted" style={{ marginBottom: 10, lineHeight: 1.8 }}>
              {Object.entries(result.report.problem.domain_sizes).map(([s, n]) => `s${s}:${n}`).join("  ")}
            </div>
            <div className="panel-title">VARIABLES</div>
            <div className="mono tiny" style={{ lineHeight: 1.8 }}>{result.csp.variables.map((v) => v.name).join(", ")}</div>
            <div className="panel-title" style={{ marginTop: 14 }}>SCENE 5 DOMAIN (example)</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
              {result.csp.domains["5"]?.map((d) => (
                <span key={d.id} className={`tag ${d.initially_available ? "" : "bad"}`}>
                  {d.label}{!d.initially_available && " ✕"}
                </span>
              ))}
            </div>
            <p className="tiny dim" style={{ marginTop: 10, lineHeight: 1.5 }}>{result.csp.rule_gate_note}</p>
          </div>
        </>
      )}

      {tab === "constraints" && result && (
        <>
          <div className="drawer-section">
            <h3 className="serif">Generated Constraints ({result.csp.constraints.length})</h3>
            <table className="tbl">
              <tbody>
                {result.csp.constraints.map((c) => (
                  <tr key={c.id}>
                    <td className="mono amber" style={{ width: 40 }}>{c.id}</td>
                    <td>
                      <div className="tiny" style={{ color: "var(--text)" }}>{c.description}</div>
                      <div className="tiny dim mono" style={{ marginTop: 2 }}>{c.formal}</div>
                    </td>
                    <td className="tiny dim" style={{ width: 70 }}>{c.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === "rules" && kb && (
        <>
          <div className="drawer-section">
            <h3 className="serif">Forward-Chaining Rules ({kb.rules.length})</h3>
            <div className="console" style={{ maxHeight: 380 }}>
              {kb.rules.map((r) => (
                <div key={r.id} className="ln t-dim" style={{ marginBottom: 4 }}>
                  <span className="t-info">{r.id}</span> IF {(r.if.facts ?? []).join(" ∧ ")}
                  {Object.entries(r.if.character_traits ?? {}).map(([k, v]) => ` ∧ ${k}∈{${v.join("|")}}`)}{" "}
                  THEN <span className="t-pass">{r.then.assert_facts.join(", ")}</span>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {tab === "report" && result && (
        <>
          <div className="drawer-section">
            <h3 className="serif">Run Report</h3>
            <div className="drawer-stats">
              <div className="drawer-stat">
                <span className="drawer-stat-val">{result.report.search.states_generated}</span>
                <span className="drawer-stat-label">States Generated</span>
              </div>
              <div className="drawer-stat">
                <span className="drawer-stat-val">{result.report.search.states_evaluated}</span>
                <span className="drawer-stat-label">States Evaluated</span>
              </div>
              <div className="drawer-stat">
                <span className="drawer-stat-val bad">{result.report.search.states_rejected}</span>
                <span className="drawer-stat-label">Rejected</span>
              </div>
              <div className="drawer-stat">
                <span className="drawer-stat-val amber">{result.report.search.backtracks}</span>
                <span className="drawer-stat-label">Backtracks</span>
              </div>
            </div>
            <table className="tbl" style={{ marginTop: 12 }}>
              <tbody>
                <tr><td>Max depth</td><td className="num">{result.report.search.max_depth}</td></tr>
                <tr><td>Elapsed</td><td className="num">{result.report.search.elapsed_seconds.toFixed(2)}s</td></tr>
                <tr><td>Completed normally</td><td className="num">{String(result.report.search.search_completed_normally)}</td></tr>
              </tbody>
            </table>
            <details style={{ marginTop: 12 }}>
              <summary className="small muted" style={{ cursor: "pointer", padding: "4px 0" }}>Raw producer request</summary>
              <pre className="console" style={{ whiteSpace: "pre-wrap", fontSize: "0.7rem" }}>{JSON.stringify(result.report.problem.request, null, 2)}</pre>
            </details>
            <details style={{ marginTop: 12 }}>
              <summary className="small muted" style={{ cursor: "pointer", padding: "4px 0" }}>Final constraint audit (all pass)</summary>
              <div className="ctrack" style={{ marginTop: 8 }}>
                {result.final_story.constraint_checks.map((c) => (
                  <div key={c.id} className="crow pass">
                    <span className="cid">{c.id}</span>
                    <span className="cdesc">{c.description}</span>
                    <span className="cmark ok">✓</span>
                  </div>
                ))}
              </div>
            </details>
          </div>
        </>
      )}

      {tab === "compare" && (
        <>
          <div className="drawer-section">
            <h3 className="serif">Uninformed vs Informed Search</h3>
            <p className="small muted" style={{ marginBottom: 10 }}>Same problem, same constraint checks, different strategies.</p>
            <button
              className="btn"
              disabled={compBusy || !currentRunId}
              onClick={async () => {
                setCompBusy(true);
                try {
                  setComp(await fetchComparison(currentRunId!, "bfs"));
                } finally {
                  setCompBusy(false);
                }
              }}
            >
              {compBusy ? "running…" : "RUN BFS / DFS COMPARISON"}
            </button>
            {comp && (
              <div style={{ marginTop: 12 }}>
                <table className="tbl">
                  <thead>
                    <tr>
                      <th>Strategy</th>
                      <th className="num">States</th>
                      <th className="num">Found</th>
                      <th className="num">Rejected</th>
                      <th className="num">Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.values(comp).map((e) => (
                      <tr key={e.algorithm}>
                        <td className="tiny">{e.algorithm}</td>
                        <td className="num">{e.states_generated}</td>
                        <td className="num">{e.valid_candidates}</td>
                        <td className="num">{e.states_rejected}</td>
                        <td className="num">{e.elapsed_seconds.toFixed(2)}s</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {comp && (
              <p className="tiny dim" style={{ marginTop: 10, lineHeight: 1.5 }}>
                BFS explores level-by-level (many states before any complete story); DFS goes deep but
                wastes time in rule-gated dead ends; the informed backtracking search reaches valid
                stories with the least exploration — and finds all requested candidates.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
