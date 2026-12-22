
// Playback engine: drives the UI from the REAL backend event stream with
// play / pause / step / speed controls. Never invents events - it only
// paces the delivery of events that actually happened during the run.

import { streamEvents } from "./api";
import { cacheEvents, cachedEvents } from "./streamCache";
import type { StreamEvent } from "./streamCache";

export type PlayState = "idle" | "capturing" | "playing" | "paused" | "done";

export interface PlaybackSnapshot {
  events: StreamEvent[];   // events revealed so far (the playhead)
  total: number;           // total events captured
  state: PlayState;
  speed: number;
  atEnd: boolean;
}

type Listener = (s: PlaybackSnapshot) => void;

class Playback {
  private all: StreamEvent[] = [];
  private head = 0;
  private state: PlayState = "idle";
  private speed = 1;
  private timer: number | null = null;
  private listeners = new Set<Listener>();
  private stopStream: (() => void) | null = null;
  private runId: string | null = null;
  private lastTick = 0;

  subscribe(l: Listener) {
    this.listeners.add(l);
    l(this.snapshot());
    return () => this.listeners.delete(l);
  }

  snapshot(): PlaybackSnapshot {
    return {
      events: this.all.slice(0, this.head),
      total: this.all.length,
      state: this.state,
      speed: this.speed,
      atEnd: this.head >= this.all.length,
    };
  }

  private notify() {
    const s = this.snapshot();
    this.listeners.forEach((l) => l(s));
  }

  // ---- lifecycle -------------------------------------------------
  start(runId: string) {
    this.stopStream?.();
    this.all = cachedEvents(runId) ?? [];
    this.head = 0;
    this.state = this.all.length ? "playing" : "capturing";
    this.runId = runId;
    this.notify();

    this.stopStream = streamEvents(runId, {
      onEvent: (ev) => {
        // skip if we already have this seq (reconnect)
        if (this.all.some((e) => e.seq === ev.seq)) return;
        this.all.push(ev);
        if (this.all.length % 25 === 0) cacheEvents(runId, this.all);
        if (this.state === "capturing" && this.head === 0) {
          // first events arriving: begin playing automatically
          this.state = "playing";
          this.schedule();
        }
        this.notify();
      },
      onDone: () => {
        cacheEvents(runId, this.all);
        this.streamDone = true;
        if (this.state === "capturing") {
          this.state = "playing";
          this.schedule();
        }
        this.notify();
      },
    });
    this.schedule();
  }

  stop() {
    this.stopStream?.();
    this.stopStream = null;
    this.streamDone = false;
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = null;
    this.head = 0;
    this.state = "idle";
    this.notify();
  }

  /** Hard reset for a new run. */
  newRun(runId: string) {
    this.stop();
    this.start(runId);
  }

  // ---- controls --------------------------------------------------
  play() {
    if (this.state === "playing") return;
    if (this.state === "done" || this.head >= this.all.length) {
      this.head = 0;
    }
    this.state = "playing";
    this.lastTick = performance.now();
    this.schedule();
    this.notify();
  }

  rewind() {
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = null;
    this.head = 0;
    this.state = "playing";
    this.lastTick = performance.now();
    this.schedule();
    this.notify();
  }

  pause() {
    if (this.state !== "playing") return;
    this.state = "paused";
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = null;
    this.notify();
  }

  /** Advance exactly one real event. */
  step() {
    if (this.head < this.all.length) {
      this.head += 1;
      if (this.head >= this.all.length && this.state !== "capturing") {
        this.state = "done";
      }
      this.notify();
    } else if (this.state === "capturing") {
      // no events buffered yet - wait for capture, then consume one
      this.state = "paused";
      this.notify();
    }
  }

  setSpeed(s: number) {
    this.speed = s;
    this.notify();
  }

  jumpToEnd() {
    this.head = this.all.length;
    this.state = this.all.length ? "done" : this.state;
    if (this.runId) cacheEvents(this.runId, this.all);
    this.notify();
  }

  // ---- pacing ----------------------------------------------------
  private schedule() {
    if (this.timer) window.clearTimeout(this.timer);
    if (this.state !== "playing") return;
    if (this.head >= this.all.length) {
      if (this.state === "playing" && this.stopStream && this.streamEnded()) {
        this.state = "done";
        this.notify();
        return;
      }
      this.timer = window.setTimeout(() => this.schedule(), 120);
      return;
    }
    const delay = this.eventDelay(this.all[this.head]);
    this.timer = window.setTimeout(() => {
      const now = performance.now();
      const elapsed = now - this.lastTick;
      this.lastTick = now;
      // catch up if the tab was inactive
      const burst = elapsed > 1200 ? Math.min(12, Math.round(elapsed / (delay || 120))) : 1;
      for (let i = 0; i < burst && this.head < this.all.length; i++) this.head += 1;
      if (this.head >= this.all.length && this.streamEnded() && this.state === "playing") {
        this.state = "done";
        this.notify();
        return;
      }
      this.notify();
      this.schedule();
    }, delay);
  }

  private streamEnded() {
    return this.stopStream == null || this.streamDone;
  }

  private streamDone = false;

  private eventDelay(ev: StreamEvent): number {
    // Pacing heuristics per event type (pure UI pacing - the events are real).
    const base = 340 / this.speed;
    switch (ev.type) {
      case "CONSTRAINT_FAILED":
      case "BACKTRACK_STARTED":
        return base * 1.7; // let the failure breathe
      case "CANDIDATE_COMPLETED":
      case "CANDIDATE_SELECTED":
      case "SCORE_CALCULATED":
      case "SEARCH_COMPLETED":
      case "FINAL_STORY_GENERATED":
        return base * 2.2;
      case "STATE_CREATED":
        return base * 0.75;
      case "CONSTRAINT_CHECK":
      case "CONSTRAINT_PASSED":
        return base * 0.55;
      default:
        return base;
    }
  }
}

export const playback = new Playback();
