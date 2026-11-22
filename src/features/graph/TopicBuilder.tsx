import { AlertTriangle, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { isAvailable, unavailableReason } from "@core/providers/registry";
import { batchCount, buildTopics, SNIPPET_CHARS } from "@core/topics/topics";
import type { ProviderInfo } from "@core/types";
import { Button, Card, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { cn, errorMessage } from "@/lib/utils";
import { LocalityBadge } from "../providers/ProviderPicker";

interface Props {
  providers: ProviderInfo[];
  conversationCount: number;
  onBuilt: (topicSetId: number) => void;
  onCancel?: () => void;
}

/**
 * Pick a model and build a topic graph. Local models are the default and send
 * nothing anywhere; online models need a one-time confirmation per model.
 */
export function TopicBuilder({ providers, conversationCount, onBuilt, onCancel }: Props) {
  // Local first: Ollama models and local endpoints, then the CLIs.
  const options = useMemo(
    () => [...providers].sort((a, b) => Number(b.locality === "local") - Number(a.locality === "local")),
    [providers],
  );
  const firstReady = options.find(isAvailable);
  const [choice, setChoice] = useState<string>(firstReady?.id ?? "");
  const [consented, setConsented] = useState<string[]>([]);
  const [confirm, setConfirm] = useState(false);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    api.getSetting<string[]>("topicConsent").then(
      (c) => setConsented(c ?? []),
      () => {},
    );
  }, []);
  useEffect(() => {
    if (!options.some((p) => p.id === choice && isAvailable(p))) setChoice(firstReady?.id ?? "");
  }, [options, choice, firstReady]);

  const provider = options.find((p) => p.id === choice);
  const isOnline = provider?.locality === "cloud";
  const needsConsent = isOnline && !consented.includes(choice);
  const calls = batchCount(conversationCount);
  const busy = progress !== null;

  const build = async () => {
    if (!provider) return;
    setError(null);
    try {
      if (needsConsent) {
        if (!confirm) return setError("Please confirm before sending chat titles to an online model.");
        const next = [...consented, provider.id];
        await api.setSetting("topicConsent", next);
        setConsented(next);
      }
      abort.current = new AbortController();
      const signal = abort.current.signal;
      setProgress([0, calls]);
      const inputs = await api.listTopicInputs();
      const set = await buildTopics({
        providerId: provider.id,
        inputs,
        run: (id, prompt) => {
          // Stop also kills the running CLI / request instead of waiting for it.
          const runId = crypto.randomUUID();
          const cancel = () => void api.cancelRun(runId);
          signal.addEventListener("abort", cancel, { once: true });
          return api.runPrompt(id, prompt, { runId }).finally(() => signal.removeEventListener("abort", cancel));
        },
        onProgress: (d, t) => setProgress([d, t]),
        signal,
      });
      const id = await api.saveTopicSet(provider.id, provider.label, inputs.length, set);
      onBuilt(id);
    } catch (err) {
      if ((err as Error).name !== "AbortError") setError(errorMessage(err));
    } finally {
      setProgress(null);
      abort.current = null;
    }
  };

  return (
    <Card className="w-full max-w-xl space-y-4 p-6" aria-label="Build topic graph">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Sparkles className="h-5 w-5" /> Group chats by topic
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          A model reads the title and the start of the first message of each chat and groups them by meaning. The result
          is saved, so you only rebuild when you want to.
        </p>
      </div>

      <fieldset className="space-y-2" disabled={busy}>
        <legend className="mb-1 text-sm font-medium">Model</legend>
        {options.map((p) => {
          const ok = isAvailable(p);
          return (
            <label
              key={p.id}
              className={cn(
                "flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm",
                ok ? "cursor-pointer hover:bg-accent" : "cursor-not-allowed opacity-55",
                choice === p.id && "border-primary ring-1 ring-primary",
              )}
            >
              <input
                type="radio"
                name="topic-model"
                checked={choice === p.id}
                disabled={!ok}
                onChange={() => setChoice(p.id)}
              />
              <span className="font-medium">{p.label}</span>
              <LocalityBadge provider={p} />
              <span className="ml-auto truncate text-xs text-muted-foreground">
                {ok ? (p.locality === "local" ? "Fully private" : p.vendor) : unavailableReason(p)}
              </span>
            </label>
          );
        })}
      </fieldset>

      {isOnline && (
        <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          <p className="flex gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <span>
              For each of your {conversationCount} chats, its <b>title</b> and the{" "}
              <b>first {SNIPPET_CHARS} characters</b> of your first message will be sent to <b>{provider?.vendor}</b> (
              {calls} {calls === 1 ? "request" : "requests"}). Full chats are never sent.
            </span>
          </p>
          {needsConsent && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />I understand,
              send them to {provider?.vendor}
            </label>
          )}
        </div>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="flex items-center gap-2">
        <Button onClick={() => void build()} disabled={!provider || busy || conversationCount === 0}>
          {busy ? <Spinner /> : <Sparkles className="h-4 w-4" />}
          {busy ? `Grouping… ${progress![0]} of ${progress![1]}` : "Build topic graph"}
        </Button>
        {busy && (
          <Button variant="outline" onClick={() => abort.current?.abort()}>
            Stop
          </Button>
        )}
        {!busy && onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
      {!firstReady && (
        <p className="text-sm text-muted-foreground">Set up a model on the Apps &amp; import tab first.</p>
      )}
    </Card>
  );
}
