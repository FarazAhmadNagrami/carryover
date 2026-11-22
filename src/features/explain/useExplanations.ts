import { useCallback, useState } from "react";
import { buildExplainPrompt } from "@core/explain/prompt";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/utils";
import type { Explanation } from "./Explanations";

interface Target {
  /** Key the explanations are grouped under (one list per response card). */
  key: string;
  providerId: string;
  /** Shown under the explanation ("Explained by Codex"). */
  providerLabel?: string;
  question: string;
  answer: string;
  responseId?: number;
}

/** Explanations grouped per response. V1 explains with the model that answered. */
export function useExplanations() {
  const [byKey, setByKey] = useState<Record<string, Explanation[]>>({});

  const patch = (key: string, id: string, fn: (e: Explanation) => Explanation) =>
    setByKey((s) => ({ ...s, [key]: (s[key] ?? []).map((e) => (e.id === id ? fn(e) : e)) }));

  const explain = useCallback(async (t: Target, quote: string) => {
    const id = crypto.randomUUID();
    setByKey((s) => ({
      ...s,
      [t.key]: [...(s[t.key] ?? []), { id, quote, status: "running", answer: "", by: t.providerLabel }],
    }));
    try {
      const answer = await api.runPrompt(t.providerId, buildExplainPrompt(t.question, t.answer, quote));
      patch(t.key, id, (e) => ({ ...e, status: "done", answer }));
      if (t.responseId !== undefined)
        void api.saveExplanation(t.responseId, t.providerId, quote, answer).catch(() => {});
    } catch (err) {
      patch(t.key, id, (e) => ({ ...e, status: "error", error: errorMessage(err) }));
    }
  }, []);

  const remove = useCallback(
    (key: string, id: string) => setByKey((s) => ({ ...s, [key]: (s[key] ?? []).filter((e) => e.id !== id) })),
    [],
  );
  const reset = useCallback(() => setByKey({}), []);

  return { byKey, explain, remove, reset };
}
