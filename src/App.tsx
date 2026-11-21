import { Network, Scale, Upload } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { isTauri } from "@/lib/api";
import { ComparePage } from "./features/compare/ComparePage";
import { GraphPage } from "./features/graph/GraphPage";
import { ImportPage } from "./features/import/ImportPage";
import { useProviders } from "./features/providers/useProviders";

const TABS = [
  { id: "compare", label: "Compare", icon: Scale },
  { id: "graph", label: "Memory graph", icon: Network },
  { id: "import", label: "Import", icon: Upload },
] as const;
type Tab = (typeof TABS)[number]["id"];

export default function App() {
  const [tab, setTab] = useState<Tab>("compare");
  const [dataVersion, setDataVersion] = useState(0);
  const { providers, loading, error, refresh } = useProviders();

  if (!isTauri()) {
    return (
      <p className="p-6 text-sm">
        Carryover runs as a desktop app. Start it with <code>pnpm tauri dev</code>.
      </p>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-6 border-b border-border px-6 py-3">
        <h1 className="text-lg font-semibold tracking-tight">Carryover</h1>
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
        <span className="ml-auto text-xs text-muted-foreground">All data stays on this computer.</span>
      </header>
      {error && <p className="bg-red-500/10 px-6 py-2 text-sm text-destructive">Model detection failed: {error}</p>}
      <main className="min-h-0 flex-1 overflow-auto">
        {tab === "compare" && (
          <ComparePage providers={providers} providersLoading={loading} onRefreshProviders={refresh} />
        )}
        {tab === "graph" && <GraphPage refreshKey={dataVersion} onGoImport={() => setTab("import")} />}
        {tab === "import" && <ImportPage onImported={() => setDataVersion((v) => v + 1)} />}
      </main>
    </div>
  );
}
