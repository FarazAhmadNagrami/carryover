export type RunStatus = "running" | "done" | "error";

export interface Run {
  providerId: string;
  runId: string;
  status: RunStatus;
  text: string;
  error?: string;
  startedAt: number;
  durationMs?: number;
  /** Database id once the comparison is saved (needed for explanations). */
  responseId?: number;
}

export interface CompareState {
  prompt: string;
  runs: Run[];
  comparisonId?: number;
}

export type CompareAction =
  | { type: "start"; prompt: string; runs: { providerId: string; runId: string }[]; now: number }
  | { type: "chunk"; runId: string; text: string }
  | { type: "done"; runId: string; text: string; now: number }
  | { type: "fail"; runId: string; error: string; now: number }
  | { type: "saved"; comparisonId: number; responseIds: number[] };

export const initialCompareState: CompareState = { prompt: "", runs: [] };

function update(state: CompareState, runId: string, fn: (r: Run) => Run): CompareState {
  return { ...state, runs: state.runs.map((r) => (r.runId === runId && r.status === "running" ? fn(r) : r)) };
}

export function compareReducer(state: CompareState, action: CompareAction): CompareState {
  switch (action.type) {
    case "start":
      return {
        prompt: action.prompt,
        runs: action.runs.map((r) => ({ ...r, status: "running", text: "", startedAt: action.now })),
      };
    case "chunk":
      return update(state, action.runId, (r) => ({ ...r, text: r.text + action.text }));
    case "done":
      // The final text is authoritative (CLIs may not stream everything).
      return update(state, action.runId, (r) => ({
        ...r,
        status: "done",
        text: action.text,
        durationMs: action.now - r.startedAt,
      }));
    case "fail":
      return update(state, action.runId, (r) => ({
        ...r,
        status: "error",
        error: action.error,
        durationMs: action.now - r.startedAt,
      }));
    case "saved":
      return {
        ...state,
        comparisonId: action.comparisonId,
        runs: state.runs.map((r, i) => ({ ...r, responseId: action.responseIds[i] })),
      };
  }
}

export const isRunning = (s: CompareState) => s.runs.some((r) => r.status === "running");
export const finishedRuns = (s: CompareState) => s.runs.filter((r) => r.status === "done" && r.text.trim());
