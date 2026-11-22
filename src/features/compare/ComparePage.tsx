import { Send, Square, Trophy } from "lucide-react";
import { useEffect, useState } from "react";
import { isAvailable } from "@core/providers/registry";
import type { ProviderInfo } from "@core/types";
import { Button, Card, Spinner, Textarea } from "@/components/ui";
import { formatDuration } from "@/lib/utils";
import { ExplainableText } from "../explain/ExplainableText";
import { Explanations, type Explanation } from "../explain/Explanations";
import { useExplanations } from "../explain/useExplanations";
import { JudgePanel } from "../judge/JudgePanel";
import { LocalityBadge, ProviderPicker } from "../providers/ProviderPicker";
import { finishedRuns, isRunning, type Run } from "./compareState";
import { DOMAIN_LABELS, suggestFor } from "@core/insights/leaderboard";
import { useLeaderboard } from "../insights/LeaderboardPage";
import { PromptLibrary } from "./PromptLibrary";
import { useCompare } from "./useCompare";

interface Props {
  providers: ProviderInfo[];
  providersLoading: boolean;
  onRefreshProviders: () => void;
  /** A prompt handed over from another screen (chat handoff); nonce makes repeats apply. */
  incomingPrompt?: { text: string; nonce: number; providerId?: string } | null;
}

export function ComparePage({ providers, providersLoading, onRefreshProviders, incomingPrompt }: Props) {
  const [prompt, setPrompt] = useState(incomingPrompt?.text ?? "");
  const [selected, setSelected] = useState<string[]>(incomingPrompt?.providerId ? [incomingPrompt.providerId] : []);
  useEffect(() => {
    if (!incomingPrompt) return;
    setPrompt(incomingPrompt.text);
    // carried over to a specific app: pick that model
    if (incomingPrompt.providerId) setSelected([incomingPrompt.providerId]);
  }, [incomingPrompt]);
  const { state, run, cancel } = useCompare();
  const explanations = useExplanations();
  const [explainWith, setExplainWith] = useState<string>("same");
  const { board } = useLeaderboard(state.comparisonId ?? 0);
  const suggestion = board && prompt.trim().length > 8 ? suggestFor(prompt, board) : null;
  const suggested = suggestion ? providers.find((p) => p.id === suggestion.providerId && isAvailable(p)) : undefined;

  // Drop selections that became unavailable after a re-detect.
  useEffect(() => {
    setSelected((s) => s.filter((id) => providers.some((p) => p.id === id && isAvailable(p))));
  }, [providers]);

  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const running = isRunning(state);
  const canSend = prompt.trim().length > 0 && selected.length > 0 && !running;
  const cloudVendors = providers.filter((p) => selected.includes(p.id) && p.locality === "cloud").map((p) => p.vendor);

  const send = () => {
    if (!canSend) return;
    explanations.reset();
    void run(prompt.trim(), selected);
  };

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-6">
      <Card className="space-y-4 p-4">
        <ProviderPicker
          providers={providers}
          selected={selected}
          onToggle={toggle}
          loading={providersLoading}
          onRefresh={onRefreshProviders}
        />
        <Textarea
          aria-label="Prompt"
          rows={4}
          placeholder="Ask one question, get answers from every selected model side by side…"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) send();
          }}
        />
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={send} disabled={!canSend}>
            {running ? <Spinner /> : <Send className="h-4 w-4" />} Send to {selected.length || "…"} model
            {selected.length === 1 ? "" : "s"}
          </Button>
          <span className="text-xs text-muted-foreground">
            {cloudVendors.length > 0
              ? `This prompt will be sent to: ${cloudVendors.join(", ")}.`
              : selected.length > 0
                ? "Everything stays on this computer."
                : "Pick at least one model."}{" "}
            Ctrl+Enter to send.
          </span>
          <div className="ml-auto">
            <PromptLibrary prompt={prompt} onUse={setPrompt} />
          </div>
        </div>
        {suggestion && suggested && (
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" role="status">
            <Trophy className="h-3.5 w-3.5" />
            For {DOMAIN_LABELS[suggestion.domain]} prompts, {suggested.label} has won {suggestion.wins} of{" "}
            {suggestion.decided} of your judged comparisons.
            {!selected.includes(suggested.id) && (
              <Button variant="outline" size="sm" className="h-6 px-2" onClick={() => toggle(suggested.id)}>
                Add {suggested.label}
              </Button>
            )}
          </p>
        )}
      </Card>

      {state.runs.length > 0 && (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          Explain selected lines with
          <select
            aria-label="Explain with"
            className="h-7 rounded-md border border-border bg-card px-2 text-xs text-foreground"
            value={explainWith}
            onChange={(e) => setExplainWith(e.target.value)}
          >
            <option value="same">the model that answered</option>
            {providers.filter(isAvailable).map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
      )}

      {state.runs.length > 0 && (
        <div
          className="grid gap-4"
          style={{ gridTemplateColumns: `repeat(${Math.min(state.runs.length, 3)}, minmax(0, 1fr))` }}
        >
          {state.runs.map((r) => (
            <ResponseCard
              key={r.runId}
              run={r}
              provider={providers.find((p) => p.id === r.providerId)}
              onCancel={() => cancel(r.runId)}
              explanations={explanations.byKey[r.runId] ?? []}
              onExplain={(quote) =>
                explanations.explain(
                  {
                    key: r.runId,
                    providerId: explainWith === "same" ? r.providerId : explainWith,
                    providerLabel: providers.find((p) => p.id === (explainWith === "same" ? r.providerId : explainWith))
                      ?.label,
                    question: state.prompt,
                    answer: r.text,
                    responseId: r.responseId,
                  },
                  quote,
                )
              }
              onRemoveExplanation={(id) => explanations.remove(r.runId, id)}
            />
          ))}
        </div>
      )}

      {!running && (
        <JudgePanel
          question={state.prompt}
          runs={finishedRuns(state)}
          providers={providers}
          comparisonId={state.comparisonId}
        />
      )}
    </div>
  );
}

interface CardProps {
  run: Run;
  provider?: ProviderInfo;
  onCancel: () => void;
  explanations: Explanation[];
  onExplain: (quote: string) => void;
  onRemoveExplanation: (id: string) => void;
}

function ResponseCard({ run, provider, onCancel, explanations, onExplain, onRemoveExplanation }: CardProps) {
  return (
    <Card className="flex min-w-0 flex-col p-4" aria-label={`Answer from ${provider?.label ?? run.providerId}`}>
      <header className="mb-3 flex items-center gap-2">
        <h3 className="font-semibold">{provider?.label ?? run.providerId}</h3>
        {provider && <LocalityBadge provider={provider} />}
        <span className="ml-auto text-xs text-muted-foreground">
          {run.status === "running" ? (
            <Button variant="ghost" size="sm" onClick={onCancel}>
              <Square className="h-3 w-3" /> Stop
            </Button>
          ) : (
            run.durationMs !== undefined && formatDuration(run.durationMs)
          )}
        </span>
      </header>
      {run.status === "error" ? (
        <p className="text-sm text-destructive">{run.error}</p>
      ) : run.text ? (
        <ExplainableText text={run.text} onExplain={run.status === "done" ? onExplain : undefined} />
      ) : (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner /> Waiting for {provider?.label ?? "the model"}…
        </p>
      )}
      {run.status === "done" && explanations.length === 0 && (
        <p className="mt-3 text-[11px] text-muted-foreground">Tip: select any line to get it explained.</p>
      )}
      <Explanations items={explanations} onRemove={onRemoveExplanation} />
    </Card>
  );
}
