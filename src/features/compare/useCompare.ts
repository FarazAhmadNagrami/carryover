import { useCallback, useReducer, useRef } from "react";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/utils";
import { compareReducer, initialCompareState } from "./compareState";

/** Send one prompt to several providers in parallel and save the result. */
export function useCompare() {
  const [state, dispatch] = useReducer(compareReducer, initialCompareState);
  const generation = useRef(0);

  const run = useCallback(async (prompt: string, providerIds: string[]) => {
    const gen = ++generation.current;
    const runs = providerIds.map((providerId) => ({ providerId, runId: crypto.randomUUID() }));
    dispatch({ type: "start", prompt, runs, now: Date.now() });

    const results = await Promise.all(
      runs.map(async ({ providerId, runId }) => {
        const startedAt = Date.now();
        try {
          const text = await api.runPrompt(providerId, prompt, {
            runId,
            onChunk: (t) => dispatch({ type: "chunk", runId, text: t }),
          });
          dispatch({ type: "done", runId, text, now: Date.now() });
          return { providerId, status: "done" as const, content: text, durationMs: Date.now() - startedAt };
        } catch (err) {
          const error = errorMessage(err);
          dispatch({ type: "fail", runId, error, now: Date.now() });
          return { providerId, status: "error" as const, content: "", error, durationMs: Date.now() - startedAt };
        }
      }),
    );

    if (gen !== generation.current) return; // a newer prompt replaced this one
    try {
      const saved = await api.saveComparison(prompt, results);
      dispatch({ type: "saved", ...saved });
    } catch {
      // Saving history is best-effort; the answers are still on screen.
    }
  }, []);

  const cancel = useCallback((runId: string) => void api.cancelRun(runId), []);

  return { state, run, cancel };
}
