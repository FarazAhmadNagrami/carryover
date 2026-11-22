import { useCallback, useEffect, useMemo, useState } from "react";
import { buildAppStatus, type DetectedApp } from "@core/apps/catalog";
import type { LocalEndpoint } from "@core/providers/endpoint";
import type { ProviderInfo, Source } from "@core/types";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/utils";

/** Everything the setup screen needs, refreshed together by "Check again". */
export function useSetupData(providers: ProviderInfo[], refreshProviders: () => Promise<void>, dataVersion: number) {
  const [detected, setDetected] = useState<DetectedApp[]>([]);
  const [imported, setImported] = useState<Partial<Record<Source, number>>>({});
  const [endpoints, setEndpoints] = useState<LocalEndpoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLocal = useCallback(async () => {
    const [apps, convs, eps] = await Promise.all([api.detectApps(), api.listConversations(), api.listEndpoints()]);
    const counts: Partial<Record<Source, number>> = {};
    for (const c of convs) counts[c.source] = (counts[c.source] ?? 0) + 1;
    setDetected(apps);
    setImported(counts);
    setEndpoints(eps);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await Promise.all([loadLocal(), refreshProviders()]);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [loadLocal, refreshProviders]);

  useEffect(() => {
    loadLocal()
      .catch((err) => setError(errorMessage(err)))
      .finally(() => setLoading(false));
  }, [loadLocal, dataVersion]);

  const apps = useMemo(() => buildAppStatus(detected, providers, imported), [detected, providers, imported]);

  const saveEndpoints = useCallback(
    async (next: LocalEndpoint[]) => {
      await api.saveEndpoints(next);
      setEndpoints(next);
      await refreshProviders();
    },
    [refreshProviders],
  );

  return { apps, endpoints, loading, error, refresh, saveEndpoints };
}
