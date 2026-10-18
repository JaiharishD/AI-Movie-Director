import { useState } from "react";
import { useStore } from "../store";
import type { SceneView } from "../types";

export default function FinalMovie() {
  const { result, setPage, setPhase } = useStore();
  const [open, setOpen] = useState<SceneView | null>(null);
  if (!result) {
    return (
      <div className="final-page">
        <div className="card" style={{ textAlign: "center", padding: "40px 20px" }}>
          <p className="muted" style={{ marginBottom: 16 }}>No movie yet — direct one first.</p>
          <button className="btn primary big" onClick={() => setPage("room")}>
            ENTER DIRECTOR'S ROOM
          </button>
        </div>
      </div>
    );
  }
  const res = result;

  const story = res.final_story;
  const rep = res.report;
  const best = viewBest();

  function viewBest() {
    const rows = res.comparison;
    const winner = rows.find((r) => r.selected);
    const reasons: string[] = [];
    if (winner) {
      reasons.push(`All ${rep.constraints.length} producer constraints satisfied (verified at every search step and re-checked on the final cut)`);
      reasons.push(`Highest heuristic score: ${winner.score}/100 among ${rows.length} valid candidates`);
      const evalr = res.evaluation[winner.label];
      const comps = [...evalr.breakdown].sort((a, b) => b.earned / b.max - a.earned / a.max);
      for (const c of comps.slice(0, 2)) {
        reasons.push(`${c.component}: ${c.earned}/${c.max} — ${c.items[0]?.detail ?? ""}`);
      }
      reasons.push(`Found after ${rep.search.backtracks} real backtracks and ${rep.search.states_rejected} rejected states`);
    }
    return reasons;
  }

  return (
    <div className="final-page">
      {/* Hero section */}
      <div className="final-hero">
        <div className="kicker">A CLASSICAL AI PRODUCTION</div>
        <h1>{story.title}</h1>
        <div className="meta">
          {story.genre} · {story.hero} vs {story.villain} · {story.goal} · a complete story in ten scenes
        </div>
        <div className="final-score">
          <span className="score-big">{story.score}</span>
          <span className="muted">/100</span>
          <span className="muted" style={{ marginLeft: 8, fontFamily: "var(--serif)", fontSize: "0.9rem" }}>
            · Candidate {story.candidate_label}
          </span>
        </div>
      </div>

      {/* Final strip - storyboard grid */}
      <div className="card">
        <div className="panel-title" style={{ marginBottom: 12 }}>THE FINAL CUT</div>
        <div className="final-strip">
          {story.scenes.map((s) => (
            <button key={s.scene} className="fcell" onClick={() => setOpen(s)}>
              <div className="top" />
              <div className="body">
                <div className="sn">SCENE {String(s.scene).padStart(2, "0")}</div>
                <div className="ev">{s.label}</div>
                <div className="pur">{s.purpose}</div>
                <div style={{ marginTop: 6 }}>
                  {s.characters.slice(0, 3).map((c) => (
                    <span key={c} className="tag">{c}</span>
                  ))}
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Two column layout */}
      <div className="final-grid">
        <div className="card win-reasons">
          <div className="panel-title" style={{ marginBottom: 12 }}>WHY THIS STORY WON</div>
          {best.map((r, i) => (
            <div key={i} className="line">
              <span className="ok">✓</span>
              <span>{r}</span>
            </div>
          ))}
          <div className="why-note" style={{ marginTop: 12 }}>
            The AI did not "feel" this story was better — it measured it: six explicit criteria,
            every point itemized in the Director's Room evaluation view.
          </div>
        </div>

        <div className="card numbers-table">
          <div className="panel-title" style={{ marginBottom: 12 }}>THE NUMBERS BEHIND THE CUT</div>
          <table className="tbl">
            <tbody>
              <tr>
                <td>States explored</td>
                <td className="num">{rep.search.states_generated}</td>
              </tr>
              <tr>
                <td>States rejected</td>
                <td className="num bad">{rep.search.states_rejected}</td>
              </tr>
              <tr>
                <td>Backtracks</td>
                <td className="num amber">{rep.search.backtracks}</td>
              </tr>
              <tr>
                <td>Valid candidates</td>
                <td className="num ok">{rep.candidates.length}</td>
              </tr>
              <tr>
                <td>Best score</td>
                <td className="num" style={{ color: "var(--gold)" }}>{story.score}/100</td>
              </tr>
            </tbody>
          </table>
          <div style={{ display: "flex", gap: 10, marginTop: 14, flexWrap: "wrap", justifyContent: "center" }}>
            <button
              className="btn"
              onClick={() => { setPhase("directing"); setPage("room"); }}
            >
              ◀ WATCH AI DECISION PROCESS AGAIN
            </button>
            <button className="btn ghost" onClick={() => { setPage("room"); }}>
              NEW PRODUCTION
            </button>
          </div>
        </div>
      </div>

      {/* Scene modal */}
      {open && (
        <div className="overlay" onClick={() => setOpen(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="kicker mono tiny amber">
              SCENE {String(open.scene).padStart(2, "0")}
            </div>
            <h2 className="serif" style={{ fontSize: "1.5rem", marginTop: 4 }}>{open.label}</h2>
            <p className="muted small">{open.purpose}</p>
            <div style={{ margin: "10px 0" }}>
              {open.characters.map((c) => (
                <span key={c} className="tag">{c}</span>
              ))}
            </div>
            <div className="panel-title" style={{ marginTop: 14 }}>WHY THIS SCENE WAS SELECTED</div>
            <p className="small">{open.why_selected}</p>
            {open.rules_fired.length > 0 && (
              <>
                <div className="panel-title" style={{ marginTop: 12 }}>RULES FIRED AT THIS POINT</div>
                {open.rules_fired.map((r) => (
                  <p key={r.rule_id} className="tiny" style={{ marginBottom: 4 }}>
                    <span className="mono amber">{r.rule_id}</span> — {r.statement}
                    <span className="dim" style={{ marginLeft: 4 }}>
                      (derived: {r.new_facts.join(", ")})
                    </span>
                  </p>
                ))}
              </>
            )}
            <div style={{ display: "flex", gap: 16, marginTop: 14, flexWrap: "wrap", justifyContent: "center" }} className="tiny dim">
              <span>conflict intensity +{open.conflict_delta}</span>
              <span>score contribution +{open.score_contribution}</span>
              <span>facts: {open.provides_facts.join(", ") || "—"}</span>
            </div>
            <button className="btn" style={{ marginTop: 16 }} onClick={() => setOpen(null)}>
              CLOSE
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
