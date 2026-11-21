import { useCallback, useEffect, useState } from "react";
import { buildProviderList } from "@core/providers/registry";
import type { ProviderInfo } from "@core/types";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/utils";

/** Detect installed CLIs / local models once, with a manual refresh. */
export function useProviders() {
  const [providers, setProviders] = useState<ProviderInfo[]>(() => buildProviderList([]));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setProviders(buildProviderList(await api.detectProviders()));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { providers, loading, error, refresh };
}
