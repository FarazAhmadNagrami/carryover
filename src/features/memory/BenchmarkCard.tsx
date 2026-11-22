import { FlaskConical } from "lucide-react";
import { useState } from "react";
import { buildRecallPrompt, pct, scoreRecall, type RecallScore } from "@core/memory/benchmark";
import { renderMemoryPack } from "@core/memory/insights";
import type { Fact } from "@core/memory/memory";
import { isAvailable } from "@core/providers/registry";
import type { ProviderInfo } from "@core/types";
import { Button, Card, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/utils";

/** "How well does a model know me after a transfer?" Recall with vs without the memory pack. */
export function BenchmarkCard({ providers, facts }: { providers: ProviderInfo[]; facts: Fact[] }) {
  const ready = providers.filter(isAvailable);
  const [choice, setChoice] = useState(ready[0]?.id ?? "");
  const [result, setResult] = useState<{ without: RecallScore; with: RecallScore } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const approved = facts.filter((f) => f.status === "approved").length;
  const provider = ready.find((p) => p.id === choice) ?? ready[0];

  const run = async () => {
    if (!provider) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const [cold, warm] = await Promise.all([
        api.runPrompt(provider.id, buildRecallPrompt()),
        api.runPrompt(provider.id, buildRecallPrompt(renderMemoryPack(facts))),
      ]);
      setResult({ without: scoreRecall(cold, facts), with: scoreRecall(warm, facts) });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const Bar = ({ label, s }: { label: string; s: RecallScore }) => (
    <div className="flex items-center gap-2 text-sm">
      <span className="w-32 shrink-0">{label}</span>
      <span className="h-2 flex-1 overflow-hidden rounded bg-muted">
        <span className="block h-full bg-primary" style={{ width: `${pct(s)}%` }} />
      </span>
      <span className="w-24 text-right tabular-nums">
        {s.matched} of {s.total} ({pct(s)}%)
      </span>
    </div>
  );

  return (
    <Card className="space-y-3 p-5" aria-label="Memory transfer test">
      <div className="flex flex-wrap items-center gap-2">
        <FlaskConical className="h-5 w-5" />
        <h2 className="font-semibold">Memory transfer test</h2>
        <span className="text-sm text-muted-foreground">
          How well does a model know you, with and without your memory?
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <select
          aria-label="Test model"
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
        <Button size="sm" onClick={() => void run()} disabled={busy || approved === 0 || !provider}>
          {busy && <Spinner />} Run test
        </Button>
        <span className="text-xs text-muted-foreground">
          {approved === 0
            ? "Approve some memories first."
            : `Asks twice. The second ask includes your ${approved} approved memories${provider?.locality === "cloud" ? `, sent to ${provider.vendor}` : ""}.`}
        </span>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {result && (
        <div className="space-y-1.5" role="status">
          <Bar label="Without memory" s={result.without} />
          <Bar label="With Carryover" s={result.with} />
          <p className="text-xs text-muted-foreground">
            Scored on this computer: a memory counts if one line of the answer restates most of its key words.
          </p>
        </div>
      )}
    </Card>
  );
}
