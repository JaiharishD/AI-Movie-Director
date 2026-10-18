# AI Movie Director - Explainable Classical AI Story Planner

An interactive, explainable AI movie director built entirely on **Classical Artificial Intelligence** techniques (Deterministic AI — no generative LLMs or black-box neural nets).

The user acts as the **Producer** (choosing genre, hero, villain, goal, ending type, and custom constraints), and the system acts as the **Director** — planning a coherent 10-scene movie storyboard while visualizing search trees, constraint checks, forward checking, rule deductions, and heuristic scoring in real-time.

---

## Classical AI Core Foundations

1. **Constraint Satisfaction Problem (CSP)**
   - Models narrative beats as variables and available plot events as variable domains.
   - Enforces narrative consistency, role consistency, pacing, character presence, and user constraints.

2. **Backtracking Search with Forward Checking**
   - Systematically searches through scene combinations.
   - Forward checking prunes conflicting events early to prevent dead ends before exploring deeper levels.

3. **Forward-Chaining Rule Engine**
   - Deductive reasoning based on world rules and character states (`hero_alive`, `climax_reached`, `secret_revealed`, etc.) to trigger plot developments and enforce causality.

4. **Heuristic Evaluation Function**
   - Multi-factor heuristic scoring evaluates candidate stories across narrative arc, thematic alignment, pacing curve, and character conflict.

5. **Search Algorithm Comparison**
   - Compare Backtracking search against uninformed search strategies (BFS & DFS) to analyze visited nodes, branching factor, and execution time.

---

## Project Structure

```text
AI-Movie-Director/
│
├── backend/
│   ├── ai/
│   │   ├── backtracking.py     # Backtracking search + Forward Checking
│   │   ├── csp.py              # CSP definition, variables, constraints
│   │   ├── heuristic.py        # Story scoring & evaluation metrics
│   │   ├── knowledge_base.py   # Event, character, and rule stores
│   │   ├── movie_director.py   # Story planning orchestration
│   │   ├── rule_engine.py      # Forward-chaining rule engine
│   │   └── search.py           # BFS / DFS search comparison
│   ├── knowledge/              # JSON definitions (events, characters, rules)
│   ├── models/                 # Pydantic state & constraint models
│   ├── tests/                  # Pytest unit & pipeline test suite
│   └── main.py                 # FastAPI app + SSE streaming endpoints
│
└── frontend/
    ├── src/
    │   ├── pages/              # Home, Director's Room, Final Movie, How It Works
    │   ├── store.tsx           # Global state management
    │   ├── playback.ts         # SSE event replay & timeline control
    │   └── index.css           # Cinephile dark-themed styling
    └── vite.config.ts
```

---

## Getting Started

### Prerequisites

- **Python 3.10+**
- **Node.js 18+** and **npm**

---

### 1. Backend Setup

From the root project directory:

**Create and activate a virtual environment:**
```bash
python -m venv .venv
```

- **Windows PowerShell:**
  ```powershell
  .venv\Scripts\Activate.ps1
  ```
- **macOS / Linux:**
  ```bash
  source .venv/bin/activate
  ```

**Install dependencies:**
```bash
pip install fastapi uvicorn pydantic pytest anyio
```

**Run the backend server:**
```bash
uvicorn backend.main:app --port 8001 --reload
```
> The API will be live at `http://localhost:8001`.

**Run tests:**
```bash
pytest
```

---

### 2. Frontend Setup

In a new terminal window:

**Navigate to the frontend folder:**
```bash
cd frontend
```

**Install dependencies:**
```bash
npm install
```

**Run the development server:**
```bash
npm run dev
```
> The web application will be live at `http://localhost:5173`.

---

## Key Features

- **Producer Controls**: Configure genre, characters, pacing, and story requirements.
- **Director's Control Room**: Live visualization of the search tree, decisions, dead ends, and rule engine deductions via Server-Sent Events (SSE).
- **Final Movie Cut**: Screenplay script reader with scene-by-scene breakdown and heuristic score breakdown.
- **Algorithm Comparison**: Benchmarking performance and node exploration between Backtracking, BFS, and DFS.