import { AlertTriangle, CheckCircle2, Eye, EyeOff, Gavel, HelpCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { defaultCriteria } from "@core/judge/criteria";
import { runJudge } from "@core/judge/runJudge";
import { isAvailable } from "@core/providers/registry";
import type { JudgeCriterion, JudgeVerdict, ProviderInfo } from "@core/types";
import { Badge, Button, Card, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { cn, errorMessage } from "@/lib/utils";
import type { Run } from "../compare/compareState";
import { LocalityBadge } from "../providers/ProviderPicker";
import { CriteriaPicker } from "./CriteriaPicker";

interface Props {
  question: string;
  /** Finished, non-empty runs. */
  runs: Run[];
  providers: ProviderInfo[];
  comparisonId?: number;
}

const SLOTS = ["A", "B"] as const;

export function JudgePanel({ question, runs, providers, comparisonId }: Props) {
  const judges = providers.filter(isAvailable);
  const contestantIds = runs.map((r) => r.providerId);
  const [judgeId, setJudgeId] = useState<string>("");
  const [pair, setPair] = useState<[string, string] | null>(null);
  const [status, setStatus] = useState<"idle" | "running" | "done" | "error">("idle");
  const [verdict, setVerdict] = useState<JudgeVerdict | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [criteria, setCriteria] = useState<JudgeCriterion[]>(defaultCriteria);
  const [instructions, setInstructions] = useState("");

  // Defaults: a judge that is not a contestant if possible; the first two answers.
  useEffect(() => {
    if (!judges.some((j) => j.id === judgeId)) {
      setJudgeId((judges.find((j) => !contestantIds.includes(j.id)) ?? judges[0])?.id ?? "");
    }
  }, [judges, judgeId, contestantIds]);
  useEffect(() => {
    const ids = runs.map((r) => r.runId);
    if (!pair || !pair.every((id) => ids.includes(id))) {
      setPair(ids.length >= 2 ? [ids[0]!, ids[1]!] : null);
      setVerdict(null);
      setStatus("idle");
    }
  }, [runs, pair]);

  const runById = useMemo(() => new Map(runs.map((r) => [r.runId, r])), [runs]);
  const labelOf = (providerId: string) => providers.find((p) => p.id === providerId)?.label ?? providerId;
  const judge = judges.find((j) => j.id === judgeId);

  if (runs.length < 2) return null;

  const [a, b] = pair ? [runById.get(pair[0])!, runById.get(pair[1])!] : [undefined, undefined];
  const selfJudging = judge && a && b && (judge.id === a.providerId || judge.id === b.providerId);

  const start = async () => {
    if (!a || !b || !judge) return;
    setStatus("running");
    setError(null);
    setVerdict(null);
    setRevealed(false);
    try {
      const v = await runJudge({
        question,
        judgeProviderId: judge.id,
        responses: [
          { id: a.runId, content: a.text },
          { id: b.runId, content: b.text },
        ],
        criteria,
        instructions,
        run: (id, prompt) => api.runPrompt(id, prompt),
      });
      // Record who wrote which answer so the leaderboard can attribute wins.
      const withContestants = { ...v, contestants: { [a.runId]: a.providerId, [b.runId]: b.providerId } };
      setVerdict(withContestants);
      setStatus("done");
      if (comparisonId !== undefined) void api.saveVerdict(comparisonId, withContestants).catch(() => {});
    } catch (err) {
      setError(errorMessage(err));
      setStatus("error");
    }
  };

  const slotName = (runId: string | "tie" | null) => {
    if (runId === null) return "No verdict";
    if (runId === "tie") return "Tie";
    const slot = pair?.[0] === runId ? "A" : "B";
    const run = runById.get(runId);
    return revealed && run ? `Model ${slot} (${labelOf(run.providerId)})` : `Model ${slot}`;
  };

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-end gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Gavel className="h-4 w-4" /> Judge
        </h2>
        <label className="ml-auto flex items-center gap-2 text-sm">
          Judge model
          <select
            className="h-8 rounded-md border border-border bg-card px-2 text-sm"
            value={judgeId}
            onChange={(e) => setJudgeId(e.target.value)}
          >
            {judges.map((j) => (
              <option key={j.id} value={j.id}>
                {j.label}
              </option>
            ))}
          </select>
        </label>
        {runs.length > 2 && pair && (
          <div className="flex items-center gap-2 text-sm">
            {SLOTS.map((slot, i) => (
              <label key={slot} className="flex items-center gap-1">
                {slot}
                <select
                  aria-label={`Answer for Model ${slot}`}
                  className="h-8 rounded-md border border-border bg-card px-2 text-sm"
                  value={pair[i]}
                  onChange={(e) => {
                    const next: [string, string] = [...pair];
                    next[i] = e.target.value;
                    if (next[0] !== next[1]) setPair(next);
                  }}
                >
                  {runs.map((r) => (
                    <option key={r.runId} value={r.runId}>
                      {labelOf(r.providerId)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        )}
        <Button onClick={start} disabled={!judge || !pair || criteria.length === 0 || status === "running"}>
          {status === "running" ? <Spinner /> : <Gavel className="h-4 w-4" />}
          {status === "running" ? "Judging (2 passes)…" : "Compare answers"}
        </Button>
      </div>

      <div className="mt-4">
        <CriteriaPicker
          criteria={criteria}
          onChange={setCriteria}
          instructions={instructions}
          onInstructionsChange={setInstructions}
          disabled={status === "running"}
        />
      </div>

      <div className="mt-3 flex flex-wrap gap-2 text-xs text-muted-foreground">
        {judge && <LocalityBadge provider={judge} />}
        {judge?.locality === "cloud" && <span>Both answers will be sent to {judge.vendor}.</span>}
        {selfJudging && (
          <Badge variant="warning">
            <AlertTriangle className="h-3 w-3" /> {judge.label} is judging its own answer. Results may be biased.
          </Badge>
        )}
      </div>

      {status === "error" && <p className="mt-3 text-sm text-destructive">Judge failed: {error}</p>}

      {verdict && (
        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            {verdict.overall.consistent ? (
              <p className="flex items-center gap-2 font-medium">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                {verdict.overall.winner === "tie" ? "It's a tie" : `${slotName(verdict.overall.winner)} wins`}
                <span className="text-xs font-normal text-muted-foreground">(same result with order swapped)</span>
              </p>
            ) : (
              <p className="flex items-center gap-2 font-medium">
                <HelpCircle className="h-4 w-4 text-amber-600" />
                No verdict: the judge changed its mind when the order was swapped.
              </p>
            )}
            <Button variant="outline" size="sm" className="ml-auto" onClick={() => setRevealed((r) => !r)}>
              {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              {revealed ? "Hide models" : "Reveal models"}
            </Button>
          </div>

          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-1 font-medium">Criterion</th>
                <th className="py-1 font-medium">A</th>
                <th className="py-1 font-medium">B</th>
                <th className="py-1 font-medium">Winner</th>
                <th className="py-1 font-medium">Why</th>
              </tr>
            </thead>
            <tbody>
              {verdict.categories.map((c) => (
                <tr key={c.category} className="border-t border-border align-top">
                  <td className="py-2 pr-3">{c.label}</td>
                  <td className="py-2 pr-3 tabular-nums">{c.scores[verdict.order[0]]}</td>
                  <td className="py-2 pr-3 tabular-nums">{c.scores[verdict.order[1]]}</td>
                  <td className={cn("py-2 pr-3 whitespace-nowrap", !c.consistent && "text-amber-600")}>
                    {c.consistent ? slotName(c.winner) : "Inconsistent"}
                  </td>
                  <td className="py-2 text-muted-foreground">{c.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-muted-foreground">
            Scores are averaged over both orderings (1–10). Reasons come from the first pass, where A ={" "}
            {revealed && a ? labelOf(a.providerId) : "Model A"}.
          </p>
        </div>
      )}
    </Card>
  );
}
