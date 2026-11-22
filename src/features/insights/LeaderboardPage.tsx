import { Trophy } from "lucide-react";
import { useEffect, useState } from "react";
import {
  buildLeaderboard,
  DOMAIN_LABELS,
  headlines,
  rate,
  type Domain,
  type Leaderboard,
} from "@core/insights/leaderboard";
import type { ProviderInfo } from "@core/types";
import { Card, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/utils";

/** Load past verdicts and turn them into a leaderboard. */
export function useLeaderboard(refreshKey = 0) {
  const [board, setBoard] = useState<Leaderboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.listVerdicts().then(
      (v) => setBoard(buildLeaderboard(v)),
      (e) => setError(errorMessage(e)),
    );
  }, [refreshKey]);
  return { board, error };
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

export function LeaderboardPage({ providers }: { providers: ProviderInfo[] }) {
  const { board, error } = useLeaderboard();
  const label = (id: string) => providers.find((p) => p.id === id)?.label ?? id;

  if (error) return <p className="p-6 text-destructive">{error}</p>;
  if (!board)
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );

  const lines = headlines(board, label);
  const domains = (Object.keys(DOMAIN_LABELS) as Domain[]).filter((d) => board.standings.some((s) => s.byDomain[d]));
  const criteria = [...new Set(board.standings.flatMap((s) => Object.keys(s.byCriterion)))];

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-6">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Trophy className="h-5 w-5" /> Your leaderboard
        </h1>
        <p className="text-sm text-muted-foreground">
          Built from your own judged comparisons. Only consistent verdicts count (same winner with the answers in both
          orders). Prompt subjects are detected on this computer.
        </p>
      </div>

      {board.decided === 0 ? (
        <Card className="p-6 text-sm text-muted-foreground">
          No judged comparisons yet. Compare two models and press <b>Compare answers</b>; results show up here.
          {board.unattributed > 0 &&
            ` (${board.unattributed} older verdicts were saved before Carryover recorded which model gave which answer.)`}
        </Card>
      ) : (
        <>
          {lines.length > 0 && (
            <ul className="flex flex-wrap gap-2" aria-label="Highlights">
              {lines.map((l) => (
                <li key={l} className="rounded-full border border-border bg-card px-3 py-1 text-sm">
                  {l}
                </li>
              ))}
            </ul>
          )}

          <Card className="overflow-x-auto p-4">
            <table className="w-full text-sm" aria-label="Standings">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 font-medium">Model</th>
                  <th className="py-1 font-medium">Win rate</th>
                  <th className="py-1 font-medium">Won</th>
                  <th className="py-1 font-medium">Lost</th>
                  <th className="py-1 font-medium">Tied</th>
                  {domains.map((d) => (
                    <th key={d} className="py-1 font-medium capitalize">
                      {DOMAIN_LABELS[d]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {board.standings.map((s) => (
                  <tr key={s.providerId} className="border-t border-border">
                    <td className="py-2 pr-3 font-medium">{label(s.providerId)}</td>
                    <td className="py-2 pr-3 tabular-nums">{pct(rate(s))}</td>
                    <td className="py-2 pr-3 tabular-nums">{s.wins}</td>
                    <td className="py-2 pr-3 tabular-nums">{s.losses}</td>
                    <td className="py-2 pr-3 tabular-nums">{s.ties}</td>
                    {domains.map((d) => {
                      const t = s.byDomain[d];
                      return (
                        <td key={d} className="py-2 pr-3 tabular-nums text-muted-foreground">
                          {t ? `${t.wins}-${t.losses}${t.ties ? `-${t.ties}` : ""}` : "–"}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-muted-foreground">
              Subject columns show won-lost(-tied). {board.decided} verdicts counted
              {board.undecided ? `, ${board.undecided} inconsistent skipped` : ""}
              {board.unattributed ? `, ${board.unattributed} older unattributed skipped` : ""}.
            </p>
          </Card>

          {criteria.length > 0 && (
            <Card className="p-4">
              <h2 className="mb-2 text-sm font-semibold">Best per criterion</h2>
              <ul className="grid gap-1 text-sm sm:grid-cols-2">
                {criteria.map((c) => {
                  const best = [...board.standings]
                    .filter((s) => s.byCriterion[c])
                    .sort((x, y) => rate(y.byCriterion[c]!) - rate(x.byCriterion[c]!))[0]!;
                  const t = best.byCriterion[c]!;
                  return (
                    <li key={c} className="flex justify-between gap-2">
                      <span>{c}</span>
                      <span className="text-muted-foreground">
                        {label(best.providerId)} · {t.wins}-{t.losses}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
