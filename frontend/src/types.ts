// Types mirroring the backend API payloads.

export interface Meta {
  genres: { id: string; label: string }[];
  heroes: { id: string; label: string; description: string }[];
  villains: { id: string; label: string; description: string }[];
  goals: { id: string; label: string; description: string; genres: string[] }[];
  default_goal_by_genre: Record<string, string>;
  endings: { id: string; label: string }[];
  complexities: { id: string; label: string }[];
  constraint_options: { id: string; description: string; beginner: string }[];
  num_scenes: number;
}

export interface CastMember {
  role: string;
  name: string;
  description: string;
}

export interface Knowledge {
  characters: {
    heroes: { id: string; name: string; description: string; strength: string }[];
    supporting: { id: string; name: string; description: string; can_betray: boolean }[];
    villains: { id: string; name: string; description: string; hidden_identity: boolean }[];
  };
  events: StoryEvent[];
  rules: Rule[];
  constraint_templates: {
    structural: Template[];
    rulebook: Template[];
  };
  num_scenes: number;
}

export interface StoryEvent {
  id: string;
  label: string;
  phase: string;
  min_scene: number;
  max_scene: number;
  purpose: string;
  conflict_delta: number;
  character_focus: string[];
  requires_facts: string[];
  provides_facts: string[];
  tags: string[];
  is_ending: boolean;
  is_twist: boolean;
  is_climax: boolean;
  ending_type?: string;
}

export interface Rule {
  id: string;
  if: { facts?: string[]; character_traits?: Record<string, string[]> };
  then: { assert_facts: string[] };
  statement: string;
  beginner: string;
}

export interface Template {
  id: string;
  type: string;
  params: Record<string, unknown>;
  description: string;
  formal: string;
  beginner: string;
}

export interface Analysis {
  genre: string;
  hero: { id: string; label: string };
  villain: { id: string; label: string };
  goal: { id: string; label: string; description: string };
  ending: string;
  complexity: string;
  search_budget: { max_candidates: number; max_nodes: number; explanation: string };
  user_constraints: { id: string; description: string }[];
  required_events: { id: string; label: string; source: string; constraint: string }[];
  num_scenes: number;
}

export interface ConstraintView {
  id: string;
  type: string;
  params: Record<string, unknown>;
  description: string;
  formal: string;
  beginner: string;
  source: string;
}

export interface DomainValue {
  id: string;
  label: string;
  initially_available: boolean;
  blocked_by: string[];
}

export interface CSPView {
  variables: { scene: number; name: string }[];
  domains: Record<string, DomainValue[]>;
  constraints: ConstraintView[];
  rule_gate_note: string;
}

export interface SearchNode {
  id: number;
  parent: number | null;
  scene: number;
  value: string | null;
  depth: number;
  status: "root" | "active" | "rejected" | "dead_end" | "candidate" | "exhausted";
  reason: string;
  constraint_id: string | null;
  children: number[];
  order: number;
}

export interface Stats {
  states_generated: number;
  states_evaluated: number;
  states_rejected: number;
  backtracks: number;
  valid_candidates: number;
  max_depth: number;
  elapsed_seconds: number;
  search_completed_normally: boolean;
}

export interface CandidateView {
  index: number;
  label: string;
  assignment: Record<string, string>;
  backtracks_charged: number;
  score?: number;
}

export interface ScoreItem {
  criterion: string;
  detail: string;
  points: number;
  max: number;
}

export interface ScoreComponent {
  component: string;
  max: number;
  earned: number;
  items: ScoreItem[];
}

export interface SceneView {
  scene: number;
  event_id: string;
  label: string;
  phase: string;
  purpose: string;
  characters: string[];
  conflict_delta: number;
  provides_facts: string[];
  rules_fired: { rule_id: string; statement: string; beginner: string; new_facts: string[] }[];
  why_selected: string;
  score_contribution: number;
}

export interface FinalStory {
  title: string;
  genre: string;
  goal: string;
  hero: string;
  villain: string;
  candidate_label: string;
  score: number;
  scenes: SceneView[];
  constraint_checks: { id: string; status: string; reason: string; description: string; source: string }[];
}

export interface ComparisonRow {
  label: string;
  index: number;
  valid: boolean;
  backtracks_charged: number;
  score: number;
  selected: boolean;
  scenes: string[];
}

export interface Report {
  problem: {
    request: ProducerRequest;
    statement: string;
    variables: number;
    domain_sizes: Record<string, number>;
  };
  constraints: { id: string; description: string; source: string; formal: string }[];
  search: Stats & { algorithm: string };
  backtracking: { count: number; explanation: string };
  candidates: ComparisonRow[];
  evaluation: {
    components: Record<string, number>;
    per_candidate: Record<string, { score: number; breakdown: ScoreComponent[] }>;
  };
  final_decision: { selected: string; score: number; reason: string; title: string };
}

export interface RunResult {
  status: "ok" | "unsatisfiable";
  analysis: Analysis;
  knowledge: Knowledge;
  instantiation: { cast: Record<string, CastMember>; traits: Record<string, string> };
  csp: CSPView;
  search: {
    algorithm: string;
    stats: Stats;
    nodes: Record<string, SearchNode>;
    candidates: CandidateView[];
  };
  evaluation: Record<string, { score: number; breakdown: ScoreComponent[]; scene_contributions: Record<string, number> }>;
  comparison: ComparisonRow[];
  selected: number;
  selection_reason: string;
  final_story: FinalStory;
  report: Report;
}

export interface ProducerRequest {
  genre: string;
  hero: string;
  goal: string;
  villain: string;
  ending: string;
  complexity: string;
  constraints: string[];
  algorithm: string;
}

export type StreamEvent = { seq: number; type: string; data: any };
