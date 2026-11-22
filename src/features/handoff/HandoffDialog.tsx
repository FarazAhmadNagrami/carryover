import { ArrowRightLeft, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { SOURCE_LABELS } from "@core/graph/build";
import {
  buildCombinePrompt,
  buildContinuationPrompt,
  buildHandoffSummaryPrompt,
  buildPartNotesPrompt,
  estimateTime,
  HANDOFF_MAX_CHARS,
  MANY_PARTS,
  planHandoff,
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
  /** Called with the opening prompt for the next model (and the model to preselect, if any). */
  onContinue: (prompt: string, providerId?: string) => void;
  /** Carrying the chat over to a specific app from the graph. */
  target?: { label: string; providerId?: string };
  /** The chat was carried over (continued or copied), with the opening prompt used. */
  onDone?: (prompt: string) => void;
}

/** Summarize a chat with a model of your choice and continue it elsewhere. */
export function HandoffDialog({ conv, messages, providers, onClose, onContinue, target, onDone }: Props) {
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
  const plan = useMemo(() => planHandoff(messages), [messages]);
  const longChat = plan.parts.length > 1;
  const [mode, setMode] = useState<"quick" | "full">("quick");
  const [progress, setProgress] = useState<string | null>(null);
  const [coverage, setCoverage] = useState<string | null>(null);
  const stop = useRef<{ stopped: boolean; runId?: string }>({ stopped: false });
  const [copied, setCopied] = useState(false);
  const continueWith = target?.providerId ? ready.find((p) => p.id === target.providerId) : undefined;
  const opening = () => buildContinuationPrompt(SOURCE_LABELS[conv.source], conv.title, summary);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(opening());
      setCopied(true);
      onDone?.(opening());
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const ask = (prompt: string) => {
    const runId = crypto.randomUUID();
    stop.current.runId = runId;
    return api.runPrompt(chosen!.id, prompt, { runId });
  };

  const summarize = async () => {
    if (!chosen) return;
    stop.current = { stopped: false };
    setBusy(true);
    setError(null);
    try {
      if (mode === "quick" || !longChat) {
        setProgress(null);
        const text = await ask(buildHandoffSummaryPrompt(conv.title, messages));
        if (stop.current.stopped) return;
        setSummary(text);
        setCoverage(
          longChat
            ? `Quick summary: based on the first message and the latest part, about ${plan.quickCoverage}% of this chat.`
            : "Summary covers the whole chat.",
        );
        return;
      }
      // Full: notes on every part in order, then one request to combine them.
      const notes: string[] = [];
      for (let i = 0; i < plan.parts.length; i++) {
        setProgress(`Reading part ${i + 1} of ${plan.parts.length}…`);
        notes.push(await ask(buildPartNotesPrompt(conv.title, plan.parts[i]!, i, plan.parts.length)));
        if (stop.current.stopped) return;
      }
      setProgress("Combining the notes…");
      const text = await ask(buildCombinePrompt(conv.title, notes));
      if (stop.current.stopped) return;
      setSummary(text);
      setCoverage(
        `Full summary: read all ${plan.parts.length} parts of the chat${plan.cleanedChars < plan.originalChars * 0.95 ? " (long code blocks and pasted text were shortened)" : ""}.`,
      );
    } catch (err) {
      if (!stop.current.stopped) setError(errorMessage(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const cancel = () => {
    stop.current.stopped = true;
    if (stop.current.runId) void api.cancelRun(stop.current.runId).catch(() => {});
    setBusy(false);
    setProgress(null);
  };

  return (
    <div
      className="space-y-3 border-b border-border bg-muted/40 p-4 text-sm"
      role="dialog"
      aria-label="Hand off this chat"
    >
      <div className="flex items-center gap-2">
        <ArrowRightLeft className="h-4 w-4" />
        <h3 className="font-medium">{target ? `Carry over to ${target.label}` : "Continue with another model"}</h3>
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
          {longChat && !summary && (
            <fieldset className="space-y-1.5" disabled={busy}>
              <legend className="mb-1 text-xs text-muted-foreground">
                This chat is long ({plan.originalChars.toLocaleString("en-US")} characters). How should it be read?
              </legend>
              {(
                [
                  {
                    id: "quick",
                    title: "Quick",
                    requests: 1,
                    detail: `Reads the first message and the latest part, about ${plan.quickCoverage}% of the chat. Points from the middle can be missed.`,
                  },
                  {
                    id: "full",
                    title: "Full (best)",
                    requests: plan.requests,
                    detail: `Reads the whole chat in ${plan.parts.length} parts, then combines the notes. Long code and pasted logs are shortened.`,
                  },
                ] as const
              ).map((o) => (
                <label
                  key={o.id}
                  className={`flex cursor-pointer gap-2 rounded-md border p-2 text-xs ${mode === o.id ? "border-primary bg-accent" : "border-border"}`}
                >
                  <input
                    type="radio"
                    name="handoff-mode"
                    value={o.id}
                    checked={mode === o.id}
                    onChange={() => setMode(o.id)}
                    className="mt-0.5"
                  />
                  <span>
                    <span className="font-medium">{o.title}</span>
                    <span className="text-muted-foreground">
                      {" "}
                      · {o.requests} request{o.requests === 1 ? "" : "s"} ·{" "}
                      {estimateTime(o.requests, chosen?.locality === "local")}
                    </span>
                    <span className="block text-muted-foreground">{o.detail}</span>
                  </span>
                </label>
              ))}
              {mode === "full" && plan.requests > MANY_PARTS && chosen?.locality === "cloud" && (
                <p className="text-xs text-amber-700 dark:text-amber-300">
                  That&apos;s {plan.requests} requests on your {chosen.label} plan. A local Ollama model does it for
                  free, or use Quick.
                </p>
              )}
            </fieldset>
          )}
          {chosen?.locality === "cloud" && !summary && (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              {mode === "full" && longChat
                ? `The whole chat (about ${plan.cleanedChars.toLocaleString("en-US")} characters after shortening) will be sent to ${chosen.vendor}, in ${plan.parts.length} parts.`
                : `This chat's text (up to ${HANDOFF_MAX_CHARS.toLocaleString("en-US")} characters${trimmed ? ": the first message and the most recent part" : ""}) will be sent to ${chosen.vendor}.`}
            </p>
          )}
          {!summary && (
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={() => void summarize()} disabled={busy || !chosen}>
                {busy && <Spinner />} {busy ? (progress ?? "Summarizing…") : "Write handoff summary"}
              </Button>
              {busy && (
                <Button size="sm" variant="ghost" onClick={cancel}>
                  Stop
                </Button>
              )}
            </div>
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
              <div className="flex flex-wrap gap-2">
                {target ? (
                  <>
                    {continueWith && (
                      <Button
                        size="sm"
                        onClick={() => {
                          onDone?.(opening());
                          onContinue(opening(), continueWith.id);
                        }}
                      >
                        Continue with {target.label}
                      </Button>
                    )}
                    <Button size="sm" variant={continueWith ? "outline" : "default"} onClick={() => void copy()}>
                      {copied ? "Copied" : `Copy for ${target.label}`}
                    </Button>
                  </>
                ) : (
                  <Button size="sm" onClick={() => onContinue(opening())}>
                    Continue in Compare
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSummary("");
                    setCoverage(null);
                  }}
                  disabled={busy}
                >
                  Redo
                </Button>
              </div>
              {coverage && (
                <p className="text-[11px] text-muted-foreground" role="status">
                  {coverage}
                </p>
              )}
              <p className="text-[11px] text-muted-foreground">
                {target
                  ? `Edit the summary if needed. ${continueWith ? `"Continue" opens Compare with ${target.label} picked; ` : ""}"Copy" lets you paste it into ${target.label} yourself. The original chat stays in ${SOURCE_LABELS[conv.source]}.`
                  : "Edit the summary if needed. In Compare, pick any models and add your next message."}
              </p>
            </>
          )}
        </>
      )}
    </div>
  );
}
