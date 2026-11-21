import { describe, expect, it } from "vitest";
import { compareReducer, finishedRuns, initialCompareState, isRunning, type CompareState } from "./compareState";

const started = (): CompareState =>
  compareReducer(initialCompareState, {
    type: "start",
    prompt: "Q",
    runs: [
      { providerId: "claude-cli", runId: "r1" },
      { providerId: "codex-cli", runId: "r2" },
    ],
    now: 1000,
  });

describe("compareReducer", () => {
  it("starts one running entry per provider", () => {
    const s = started();
    expect(s.runs.map((r) => [r.providerId, r.status])).toEqual([
      ["claude-cli", "running"],
      ["codex-cli", "running"],
    ]);
    expect(isRunning(s)).toBe(true);
  });

  it("appends streamed chunks, then replaces with the final text", () => {
    let s = started();
    s = compareReducer(s, { type: "chunk", runId: "r1", text: "Hel" });
    s = compareReducer(s, { type: "chunk", runId: "r1", text: "lo" });
    expect(s.runs[0]?.text).toBe("Hello");
    s = compareReducer(s, { type: "done", runId: "r1", text: "Hello!", now: 3500 });
    expect(s.runs[0]).toMatchObject({ status: "done", text: "Hello!", durationMs: 2500 });
  });

  it("records failures per provider without touching others", () => {
    let s = started();
    s = compareReducer(s, { type: "fail", runId: "r2", error: "not signed in", now: 1200 });
    expect(s.runs[1]).toMatchObject({ status: "error", error: "not signed in" });
    expect(s.runs[0]?.status).toBe("running");
  });

  it("ignores late events for runs that already finished or belong to an old prompt", () => {
    let s = started();
    s = compareReducer(s, { type: "fail", runId: "r1", error: "cancelled", now: 1100 });
    s = compareReducer(s, { type: "chunk", runId: "r1", text: "late" });
    s = compareReducer(s, { type: "chunk", runId: "old-run", text: "stale" });
    expect(s.runs[0]?.text).toBe("");
  });

  it("attaches saved database ids in order", () => {
    let s = started();
    s = compareReducer(s, { type: "saved", comparisonId: 7, responseIds: [11, 12] });
    expect(s.comparisonId).toBe(7);
    expect(s.runs.map((r) => r.responseId)).toEqual([11, 12]);
  });

  it("lists only successful, non-empty runs as judgeable", () => {
    let s = started();
    s = compareReducer(s, { type: "done", runId: "r1", text: "A", now: 2000 });
    s = compareReducer(s, { type: "done", runId: "r2", text: "  ", now: 2000 });
    expect(finishedRuns(s).map((r) => r.runId)).toEqual(["r1"]);
    expect(isRunning(s)).toBe(false);
  });
});
