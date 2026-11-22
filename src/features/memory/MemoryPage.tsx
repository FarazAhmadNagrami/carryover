import { GitCompareArrows, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { buildConflictPrompt, parseConflicts, reviewByWeek, type Conflict } from "@core/memory/insights";
import { FACT_CATEGORIES, type FactCategory } from "@core/memory/memory";
import { isAvailable } from "@core/providers/registry";
import type { ProviderInfo } from "@core/types";
import { Button, Card, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { cn, errorMessage } from "@/lib/utils";
import { BenchmarkCard } from "./BenchmarkCard";
import { FactRow } from "./FactRow";
import { MemoryBuilder } from "./MemoryBuilder";
import { ShareCard } from "./ShareCard";
import { useMemory } from "./useMemory";

const weekLabel = (week: string) =>
  `Week of ${new Date(`${week}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}`;

export function MemoryPage({ providers }: { providers: ProviderInfo[] }) {
  const memory = useMemory();
  const facts = useMemo(() => memory.facts ?? [], [memory.facts]);
  const review = useMemo(() => reviewByWeek(facts), [facts]);
  const approved = facts.filter((f) => f.status === "approved");
  const [category, setCategory] = useState<FactCategory | "all">("all");

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-6">
      <div>
        <h1 className="text-xl font-semibold">Memory</h1>
        <p className="text-sm text-muted-foreground">
          Short facts about you, learned from your chats in every app. You decide what is kept; only approved memories
          are ever shared.
        </p>
      </div>
      {memory.error && <p className="text-sm text-destructive">{memory.error}</p>}

      <MemoryBuilder providers={providers} known={facts} onDone={() => void memory.reload()} />

      <Card className="space-y-3 p-5" aria-label="What the AI learned about you">
        <div className="flex items-center gap-2">
          <Sparkles className="h-5 w-5" />
          <h2 className="font-semibold">What the AI learned about you</h2>
          <span className="text-sm text-muted-foreground">
            {review.length === 0 ? "Nothing to review." : `${review.reduce((n, w) => n + w.facts.length, 0)} to review`}
          </span>
        </div>
        {review.map((w) => (
          <section key={w.week} aria-label={weekLabel(w.week)} className="space-y-1">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-medium">{weekLabel(w.week)}</h3>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2"
                onClick={() =>
                  void memory.setMany(
                    w.facts.map((f) => f.id),
                    "approved",
                  )
                }
              >
                Keep all
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2"
                onClick={() =>
                  void memory.setMany(
                    w.facts.map((f) => f.id),
                    "rejected",
                  )
                }
              >
                Reject all
              </Button>
            </div>
            <ul>
              {w.facts.map((f) => (
                <FactRow
                  key={f.id}
                  fact={f}
                  onApprove={() => void memory.setStatus(f.id, "approved")}
                  onReject={() => void memory.setStatus(f.id, "rejected")}
                  onEdit={(t) => void memory.updateText(f.id, t)}
                />
              ))}
            </ul>
          </section>
        ))}
      </Card>

      <ConflictsCard
        providers={providers}
        facts={facts.filter((f) => f.status !== "rejected")}
        onResolve={memory.setStatus}
      />

      <Card className="space-y-3 p-5" aria-label="Your memories">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-semibold">Your memories</h2>
          <span className="text-sm text-muted-foreground">{approved.length} approved</span>
          <div className="ml-auto flex flex-wrap gap-1">
            {(["all", ...FACT_CATEGORIES] as const).map((c) => (
              <button
                key={c}
                onClick={() => setCategory(c)}
                aria-pressed={category === c}
                className={cn(
                  "rounded-full border border-border px-2 py-0.5 text-xs capitalize",
                  category === c ? "bg-primary text-primary-foreground" : "bg-card hover:bg-accent",
                )}
              >
                {c}
              </button>
            ))}
          </div>
        </div>
        {approved.length === 0 ? (
          <p className="text-sm text-muted-foreground">Approve memories above and they appear here.</p>
        ) : (
          <ul>
            {approved
              .filter((f) => category === "all" || f.category === category)
              .map((f) => (
                <FactRow
                  key={f.id}
                  fact={f}
                  showWeight
                  onEdit={(t) => void memory.updateText(f.id, t)}
                  onDelete={() => void memory.remove(f.id)}
                />
              ))}
          </ul>
        )}
      </Card>

      <ShareCard facts={facts} />

      <BenchmarkCard providers={providers} facts={facts} />
    </div>
  );
}

function ConflictsCard({
  providers,
  facts,
  onResolve,
}: {
  providers: ProviderInfo[];
  facts: import("@core/memory/memory").Fact[];
  onResolve: (id: number, status: "rejected") => Promise<void>;
}) {
  const ready = providers
    .filter(isAvailable)
    .sort((a, b) => Number(b.locality === "local") - Number(a.locality === "local"));
  const [choice, setChoice] = useState(ready[0]?.id ?? "");
  const [conflicts, setConflicts] = useState<Conflict[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const provider = ready.find((p) => p.id === choice) ?? ready[0];

  const check = async () => {
    if (!provider) return;
    setBusy(true);
    setError(null);
    try {
      const reply = await api.runPrompt(provider.id, buildConflictPrompt(facts));
      setConflicts(parseConflicts(reply, facts));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const keep = async (c: Conflict, keepId: number) => {
    await onResolve(keepId === c.a.id ? c.b.id : c.a.id, "rejected");
    setConflicts((list) => list?.filter((x) => x !== c) ?? null);
  };

  return (
    <Card className="space-y-3 p-5" aria-label="Conflicts">
      <div className="flex flex-wrap items-center gap-2">
        <GitCompareArrows className="h-5 w-5" />
        <h2 className="font-semibold">Conflicts</h2>
        <span className="text-sm text-muted-foreground">Memories from different apps that contradict each other.</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <select
          aria-label="Conflict model"
          className="h-8 rounded-md border border-border bg-card px-2"
          value={provider?.id ?? ""}
          onChange={(e) => setChoice(e.target.value)}
        >
          {ready.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        <Button size="sm" onClick={() => void check()} disabled={busy || facts.length < 2 || !provider}>
          {busy && <Spinner />} Check for conflicts
        </Button>
        {provider?.locality === "cloud" && (
          <span className="text-xs text-muted-foreground">Sends only the short memory texts to {provider.vendor}.</span>
        )}
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {conflicts && conflicts.length === 0 && <p className="text-sm text-muted-foreground">No conflicts found.</p>}
      <ul className="space-y-2">
        {conflicts?.map((c) => (
          <li key={`${c.a.id}-${c.b.id}`} className="space-y-2 rounded-md border border-border p-3 text-sm">
            <p className="text-xs text-muted-foreground">{c.reason}</p>
            {[c.a, c.b].map((f) => (
              <div key={f.id} className="flex items-center gap-2">
                <span className="flex-1">
                  {f.text}{" "}
                  <span className="text-xs text-muted-foreground">
                    ({f.learnedAt.slice(0, 10)}
                    {c.suggested.id === f.id ? ", newer / more confident" : ""})
                  </span>
                </span>
                <Button
                  size="sm"
                  variant={c.suggested.id === f.id ? "default" : "outline"}
                  onClick={() => void keep(c, f.id)}
                >
                  Keep this
                </Button>
              </div>
            ))}
          </li>
        ))}
      </ul>
    </Card>
  );
}
