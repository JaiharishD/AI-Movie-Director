import { useState } from "react";
import { useStore } from "../store";

const STEPS = [
  {
    n: "01",
    title: "DEFINE",
    detail: "You define the movie: genre, hero, villain, goal, ending, and optional requirements.",
    tech: "Producer request → structured JSON payload.",
  },
  {
    n: "02",
    title: "CONSTRAIN",
    detail: "The AI turns every requirement into formal story rules. Nothing is negotiable after this point.",
    tech: "Requirement compilation → CSP constraints (precedence, min/max scene, tag counts, forbid).",
  },
  {
    n: "03",
    title: "SEARCH",
    detail: "The AI tries to build a story scene by scene, checking every choice against the rules as it goes.",
    tech: "Depth-first backtracking search over scene variables; LCV value ordering; forward checking prunes future domains after each assignment.",
  },
  {
    n: "04",
    title: "BACKTRACK",
    detail: "When a choice makes the story impossible, the AI steps back and tries a different scene. You watch every rejection and every retry.",
    tech: "Constraint failure or emptied domain → undo → alternative value (BACKTRACK_STARTED / BACKTRACK_COMPLETED events).",
  },
  {
    n: "05",
    title: "EVALUATE",
    detail: "Every valid storyline is graded on six criteria out of 100. The highest score becomes the movie.",
    tech: "Explicit heuristic function (structure 20, conflict 20, characters 15, requirements 15, twist 15, ending 15) → argmax with deterministic tie-breaks.",
  },
];

export default function How() {
  const { setPage } = useStore();
  const [on, setOn] = useState(0);

  return (
    <div className="how-page">
      {/* Hero */}
      <div className="how-hero">
        <h1>How the AI Directs</h1>
        <p className="how-subtitle">
          Five steps. All of them real, all of them visible in the Director's Room.
          No generative AI — the storyline comes from search, rules, and constraints, and every event
          you see was emitted by the actual algorithm.
        </p>
      </div>

      {/* Opening paragraph */}
      <div className="how-intro">
        <p>
          In the Director's Room, the left panel is your brief, the center panel is the story being
          built (and un-built) in front of you, and the right panel is the AI's live activity log — every
          constraint check, rejection, backtrack, and score, exactly as the algorithm emitted it. Use
          <span className="mono amber" style={{ margin: "0 4px" }}>STEP</span> to advance one algorithm
          event at a time, or speed controls to watch it flow.
        </p>
      </div>

      {/* Step cards */}
      <div className="how-section">
        <div className="steps">
          {STEPS.map((s, i) => (
            <button
              key={s.n}
              className={`step-card ${on === i ? "step-card-on" : ""}`}
              onClick={() => setOn(i)}
            >
              <span className="step-num">{s.n}</span>
              <b>{s.title}</b>
              <span className="step-detail">{s.detail}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Expanded explanation */}
      <div className="how-section">
        <div className="explain-card">
          <h3>
            <span className="explain-num">{STEPS[on].n}</span>
            {STEPS[on].title}
          </h3>
          <p>{STEPS[on].detail}</p>
          <span className="explain-tech">{STEPS[on].tech}</span>
        </div>
      </div>

      {/* What you will see */}
      <div className="how-section">
        <div className="explain-card">
          <div className="panel-title" style={{ marginBottom: 10 }}>WHAT YOU WILL SEE ON SCREEN</div>
          <p className="small muted">
            The interface is built like a film director's control room:
          </p>
          <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="how-feature">
              <span className="how-feature-label mono amber">TOP BAR</span>
              <span className="how-feature-desc">Shows the current project title, genre, AI status (READY / DIRECTING / COMPLETE), and run number.</span>
            </div>
            <div className="how-feature">
              <span className="how-feature-label mono amber">LEFT PANEL — BRIEF</span>
              <span className="how-feature-desc">Your producer requirements in a compact script-notes format. Click EDIT to change any parameter mid-session.</span>
            </div>
            <div className="how-feature">
              <span className="how-feature-label mono amber">CENTER — STORYBOARD</span>
              <span className="how-feature-desc">The story tree grows live as the AI searches. Each node is a scene choice. Green = valid, red = rejected, gold = candidate.</span>
            </div>
            <div className="how-feature">
              <span className="how-feature-label mono amber">RIGHT — AI ACTIVITY</span>
              <span className="how-feature-desc">A live console showing every algorithm event in sequence: constraint checks, failures, backtracks, candidate discoveries, scoring.</span>
            </div>
            <div className="how-feature">
              <span className="how-feature-label mono amber">BOTTOM STATUS BAR</span>
              <span className="how-feature-desc">Real-time statistics: algorithm, current scene, states explored, rejected, backtracks, valid candidates.</span>
            </div>
          </div>
        </div>
      </div>

      {/* Classical AI reference */}
      <div className="how-section">
        <div className="explain-card">
          <div className="panel-title" style={{ marginBottom: 10 }}>FOR THE CURIOUS — WHERE THE CLASSICAL AI LIVES</div>
          <table className="tbl">
            <tbody>
              <tr>
                <td className="mono amber">Constraint Satisfaction</td>
                <td className="small muted">Scene slots = variables; events = values; every producer choice = a formal constraint.</td>
              </tr>
              <tr>
                <td className="mono amber">Backtracking Search</td>
                <td className="small muted">Depth-first exploration with undo on failure — visible in the storyboard and console.</td>
              </tr>
              <tr>
                <td className="mono amber">Constraint Propagation</td>
                <td className="small muted">Forward checking removes impossible future choices after every placement.</td>
              </tr>
              <tr>
                <td className="mono amber">Rule-Based Reasoning</td>
                <td className="small muted">15 forward-chaining IF-THEN rules gate which scenes may follow which.</td>
              </tr>
              <tr>
                <td className="mono amber">Heuristic Evaluation</td>
                <td className="small muted">Explicit 100-point scoring function; winner = argmax.</td>
              </tr>
              <tr>
                <td className="mono amber">BFS / DFS comparison</td>
                <td className="small muted">In the Technical Inspector: uninformed search vs the informed search on the same problem.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* CTA */}
      <div className="final-note">
        <p>Ready to see the AI in action?</p>
        <button className="btn primary big" onClick={() => setPage("room")}>
          ENTER DIRECTOR'S ROOM →
        </button>
      </div>
    </div>
  );
}
