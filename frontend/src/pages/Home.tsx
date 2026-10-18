import { useStore } from "../store";

export default function Home() {
  const { setPage, result } = useStore();
  return (
    <div>
      <div className="hero">
        <div className="filmstrip" />

        {/* Framing marks - director's viewfinder */}
        <div
          className="viewfinder"
          aria-hidden="true"
        >
          <span className="vf-corner vf-tl" />
          <span className="vf-corner vf-tr" />
          <span className="vf-corner vf-bl" />
          <span className="vf-corner vf-br" />
        </div>

        <div className="hero-content">
          <div className="kicker mono">CLASSICAL AI · CONTROL ROOM</div>

          <h1>AI MOVIE DIRECTOR</h1>

          <div className="subtitle">Watch Classical AI Build a Movie</div>

          <p className="desc">
            You are the producer. The AI is the director.
            Give it your requirements and watch it reason through the story — placing scenes,
            breaking rules, backtracking, and scoring every candidate before the final cut.
          </p>

          <div className="cta">
            <button className="btn primary big" onClick={() => setPage("room")}>
              ENTER DIRECTOR'S ROOM
            </button>
            <button className="btn big ghost" onClick={() => setPage("how")}>
              HOW IT WORKS
            </button>
            {result && (
              <button className="btn big" onClick={() => setPage("final")}>
                LAST PICTURE
              </button>
            )}
          </div>
        </div>

        {/* Bottom credits */}
        <div className="hero-credits">
          <span className="credit-line">CSP</span>
          <span className="credit-sep">·</span>
          <span className="credit-line">BACKTRACKING SEARCH</span>
          <span className="credit-sep">·</span>
          <span className="credit-line">FORWARD CHECKING</span>
          <span className="credit-sep">·</span>
          <span className="credit-line">RULE ENGINE</span>
          <span className="credit-sep">·</span>
          <span className="credit-line">HEURISTIC EVALUATION</span>
        </div>

        {/* Projector light effect */}
        <div className="projector-light" aria-hidden="true" />
      </div>
    </div>
  );
}
