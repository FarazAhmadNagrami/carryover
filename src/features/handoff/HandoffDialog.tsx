import { ArrowRightLeft, X } from "lucide-react";
import { useMemo, useState } from "react";
import { SOURCE_LABELS } from "@core/graph/build";
import {
  buildContinuationPrompt,
  buildHandoffSummaryPrompt,
  HANDOFF_MAX_CHARS,
  transcriptForHandoff,
} from "@core/handoff/handoff";
import { isAvailable } from "@core/providers/registry";
import type { ConversationSummary, Message, ProviderInfo } from "@core/types";
import { Button, Spinner, Textarea } from "@/components/ui";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/utils";
import { LocalityBadge } from "../providers/ProviderPicker";

interface Props {
  conv: ConversationSummary;
  messages: Message[];
  providers: ProviderInfo[];
  onClose: () => void;
  /** Called with the opening prompt for the next model. */
  onContinue: (prompt: string) => void;
}

/** Summarize a chat with a model of your choice and continue it elsewhere. */
export function HandoffDialog({ conv, messages, providers, onClose, onContinue }: Props) {
  const ready = useMemo(
    () => providers.filter(isAvailable).sort((a, b) => Number(b.locality === "local") - Number(a.locality === "local")),
    [providers],
  );
  const [summarizer, setSummarizer] = useState(ready[0]?.id ?? "");
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = ready.find((p) => p.id === summarizer);
  const { trimmed } = transcriptForHandoff(messages);

  const summarize = async () => {
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      setSummary(await api.runPrompt(chosen.id, buildHandoffSummaryPrompt(conv.title, messages)));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="space-y-3 border-b border-border bg-muted/40 p-4 text-sm"
      role="dialog"
      aria-label="Hand off this chat"
    >
      <div className="flex items-center gap-2">
        <ArrowRightLeft className="h-4 w-4" />
        <h3 className="font-medium">Continue with another model</h3>
        <Button variant="ghost" size="icon" className="ml-auto h-6 w-6" onClick={onClose} aria-label="Close handoff">
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>
      {ready.length === 0 ? (
        <p className="text-xs text-muted-foreground">Set up a model on the Apps &amp; import tab first.</p>
      ) : (
        <>
          <label className="flex items-center gap-2 text-xs">
            Summarize with
            <select
              aria-label="Summarize with"
              className="h-7 rounded-md border border-border bg-card px-2"
              value={summarizer}
              onChange={(e) => setSummarizer(e.target.value)}
              disabled={busy}
            >
              {ready.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            {chosen && <LocalityBadge provider={chosen} />}
          </label>
          {chosen?.locality === "cloud" && (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              This chat&apos;s text (up to {HANDOFF_MAX_CHARS.toLocaleString()} characters
              {trimmed ? ": the first message and the most recent part" : ""}) will be sent to {chosen.vendor}.
            </p>
          )}
          {!summary && (
            <Button size="sm" onClick={() => void summarize()} disabled={busy || !chosen}>
              {busy && <Spinner />} {busy ? "Summarizing…" : "Write handoff summary"}
            </Button>
          )}
          {error && <p className="text-xs text-destructive">{error}</p>}
          {summary && (
            <>
              <Textarea
                aria-label="Handoff summary"
                rows={8}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
              />
              <div className="flex gap-2">
                <Button
                  size="sm"
                  onClick={() => onContinue(buildContinuationPrompt(SOURCE_LABELS[conv.source], conv.title, summary))}
                >
                  Continue in Compare
                </Button>
                <Button variant="ghost" size="sm" onClick={() => void summarize()} disabled={busy}>
                  {busy && <Spinner />} Redo
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Edit the summary if needed. In Compare, pick any models and add your next message.
              </p>
            </>
          )}
        </>
      )}
    </div>
  );
}
