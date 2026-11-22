import { useCallback, useEffect, useState } from "react";
import type { TopicSet } from "@core/topics/topics";
import { api, type TopicSetMeta } from "@/lib/api";

/** Saved topic graphs: the list of versions, the selected one and its topics. */
export function useTopicSets() {
  const [list, setList] = useState<TopicSetMeta[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [set, setSet] = useState<TopicSet | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (id: number | null) => {
    setSelectedId(id);
    setSet(id === null ? null : await api.getTopicSet(id));
  }, []);

  /** Refresh the version list and select `id` (or the newest). */
  const reload = useCallback(
    async (id?: number) => {
      setLoading(true);
      try {
        const next = await api.listTopicSets();
        setList(next);
        await load(id ?? next[0]?.id ?? null);
      } finally {
        setLoading(false);
      }
    },
    [load],
  );

  useEffect(() => {
    void reload().catch(() => setLoading(false));
  }, [reload]);

  const remove = useCallback(
    async (id: number) => {
      await api.deleteTopicSet(id);
      await reload();
    },
    [reload],
  );

  return { list, selectedId, set, loading, select: (id: number) => void load(id), reload, remove };
}
