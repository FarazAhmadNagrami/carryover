import { UpdateBanner } from "@/features/update/UpdateBanner";
import { Brain, LayoutGrid, Network, Scale, Trophy } from "lucide-react";
import { useEffect, useState } from "react";
import { Spinner } from "@/components/ui";
import { api, isDemo, isTauri } from "@/lib/api";
import { cn } from "@/lib/utils";
import { ComparePage } from "./features/compare/ComparePage";
import { GraphPage } from "./features/graph/GraphPage";
import { LeaderboardPage } from "./features/insights/LeaderboardPage";
import { MemoryPage } from "./features/memory/MemoryPage";
import { useAutoSync, useAutoSyncSetting } from "./features/import/useAutoSync";
import { useProviders } from "./features/providers/useProviders";
import { ConsentScreen, hasValidConsent, type Consent } from "./features/setup/ConsentScreen";
import { SetupPage } from "./features/setup/SetupPage";

const TABS = [
  { id: "compare", label: "Compare", icon: Scale },
  { id: "graph", label: "Memory graph", icon: Network },
  { id: "memory", label: "Memory", icon: Brain },
  { id: "leaderboard", label: "Leaderboard", icon: Trophy },
  { id: "apps", label: "Apps & import", icon: LayoutGrid },
] as const;
type Tab = (typeof TABS)[number]["id"];

export default function App() {
  const [tab, setTab] = useState<Tab>("compare");
  const [dataVersion, setDataVersion] = useState(0);
  const [consent, setConsent] = useState<Consent | null | undefined>(undefined);
  const { providers, loading, error, refresh } = useProviders();
  const autoSync = useAutoSyncSetting();
  const [toast, setToast] = useState<string | null>(null);
  const [handoffPrompt, setHandoffPrompt] = useState<{ text: string; nonce: number; providerId?: string } | null>(null);
  useAutoSync(autoSync.enabled, (message) => {
    setDataVersion((v) => v + 1);
    setToast(message);
  });
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (!isTauri() && !isDemo()) return;
    api.getSetting<Consent>("consent").then(setConsent, () => setConsent(null));
  }, []);

  if (!isTauri() && !isDemo()) {
    return (
      <p className="p-6 text-sm">
        Carryover runs as a desktop app. Start it with <code>pnpm tauri dev</code>.
      </p>
    );
  }
  if (consent === undefined) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (!hasValidConsent(consent)) {
    return (
      <ConsentScreen
        onAccepted={(c) => {
          setConsent(c);
          setTab("apps"); // first run: show what was found and what to import
        }}
      />
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-6 border-b border-border px-6 py-3">
        <h1 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
          <img src="/logo.png" alt="" className="h-6 w-6" />
          Carryover
        </h1>
        <nav className="flex gap-1" aria-label="Main">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              aria-current={tab === id ? "page" : undefined}
              className={cn(
                "flex items-center gap-2 rounded-md px-3 py-1.5 text-sm",
                tab === id ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent",
              )}
            >
              <Icon className="h-4 w-4" /> {label}
            </button>
          ))}
        </nav>
        <span className="ml-auto text-xs text-muted-foreground" role="status">
          {toast ?? (isDemo() ? "Browser preview with sample data" : "All data stays on this computer.")}
        </span>
      </header>
      <UpdateBanner />
      {error && <p className="bg-red-500/10 px-6 py-2 text-sm text-destructive">Model detection failed: {error}</p>}
      <main className="min-h-0 flex-1 overflow-auto">
        {tab === "compare" && (
          <ComparePage
            providers={providers}
            providersLoading={loading}
            onRefreshProviders={refresh}
            incomingPrompt={handoffPrompt}
          />
        )}
        {tab === "graph" && (
          <GraphPage
            refreshKey={dataVersion}
            onGoImport={() => setTab("apps")}
            providers={providers}
            onHandoff={(text, providerId) => {
              setHandoffPrompt({ text, nonce: Date.now(), providerId });
              setTab("compare");
            }}
          />
        )}
        {tab === "leaderboard" && <LeaderboardPage providers={providers} />}
        {tab === "memory" && <MemoryPage providers={providers} />}
        {tab === "apps" && (
          <SetupPage
            providers={providers}
            refreshProviders={refresh}
            dataVersion={dataVersion}
            onImported={() => setDataVersion((v) => v + 1)}
            autoSync={autoSync.enabled}
            onAutoSyncChange={autoSync.toggle}
          />
        )}
      </main>
    </div>
  );
}
