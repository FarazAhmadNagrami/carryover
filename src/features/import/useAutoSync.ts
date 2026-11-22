import { useEffect, useRef, useState } from "react";
import { SOURCE_LABELS } from "@core/graph/build";
import { api, type SessionSource } from "@/lib/api";
import { importLocalSessions } from "./importService";

export interface AutoSyncSettings {
  enabled: boolean;
}

/**
 * When auto-sync is on, the host emits `sources-changed` after an app's chats
 * change and go quiet. We then run the normal incremental import for that app,
 * but only for apps the user has imported before (opt-in per app by importing).
 */
export function useAutoSync(enabled: boolean, onSynced: (message: string) => void) {
  const busy = useRef(new Set<SessionSource>());
  const latest = useRef(onSynced);
  latest.current = onSynced;

  useEffect(() => {
    if (!enabled) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    void api
      .onSourcesChanged(async (source) => {
        if (busy.current.has(source)) return; // a sync for this app is already running
        busy.current.add(source);
        try {
          const convs = await api.listConversations();
          if (!convs.some((c) => c.source === source)) return; // never imported: leave it alone
          const res = await importLocalSessions(api, source);
          const n = res.stats.inserted + res.stats.updated;
          if (n > 0) latest.current(`Synced ${n} ${n === 1 ? "chat" : "chats"} from ${SOURCE_LABELS[source]}`);
        } catch {
          // Auto-sync is best effort; the manual Import button reports errors.
        } finally {
          busy.current.delete(source);
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [enabled]);
}

/** Load and toggle the persisted auto-sync setting. */
export function useAutoSyncSetting() {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    api.getSetting<AutoSyncSettings>("autoSync").then(
      (s) => setEnabled(!!s?.enabled),
      () => {},
    );
  }, []);
  const toggle = async (next: boolean) => {
    await api.setAutoSync(next);
    setEnabled(next);
  };
  return { enabled, toggle };
}
