import { useCallback, useEffect, useState } from "react";
import type { Fact, FactStatus } from "@core/memory/memory";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/utils";

/** All facts, with the actions the Memory tab needs. */
export function useMemory() {
  const [facts, setFacts] = useState<Fact[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setFacts(await api.listFacts());
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const act = useCallback(
    async (fn: () => Promise<unknown>) => {
      try {
        await fn();
        await reload();
      } catch (err) {
        setError(errorMessage(err));
      }
    },
    [reload],
  );

  return {
    facts,
    error,
    reload,
    setStatus: (id: number, status: FactStatus) => act(() => api.setFactStatus(id, status)),
    setMany: (ids: number[], status: FactStatus) =>
      act(() => Promise.all(ids.map((id) => api.setFactStatus(id, status)))),
    updateText: (id: number, text: string) => act(() => api.updateFactText(id, text)),
    remove: (id: number) => act(() => api.deleteFact(id)),
  };
}
