// Shared types for the Director's Room components.

import type { StreamEvent as CacheEvent } from "./streamCache";
export type StreamEvent = CacheEvent;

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
  assignment?: Record<string, string>;
}
