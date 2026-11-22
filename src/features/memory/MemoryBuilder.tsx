import { AlertTriangle, Brain } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  extractFacts,
  MEMORY_CHARS,
  memoryBatchCount,
  prepareInputs,
  type Fact,
  type MemoryInput,
} from "@core/memory/memory";
import { isAvailable } from "@core/providers/registry";
import type { ProviderInfo } from "@core/types";
import { Button, Card, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/utils";
import { LocalityBadge } from "../providers/ProviderPicker";

interface Props {
  providers: ProviderInfo[];
  known: Fact[];
  onDone: (added: number) => void;
}

/** Read new or changed chats with a chosen model and add the facts it finds for review. */
export function MemoryBuilder({ providers, known, onDone }: Props) {
  const ready = useMemo(
    () => providers.filter(isAvailable).sort((a, b) => Number(b.locality === "local") - Number(a.locality === "local")),
    [providers],
  );
  const [choice, setChoice] = useState(ready[0]?.id ?? "");
  const [pending, setPending] = useState<{ inputs: MemoryInput[]; redactions: number } | null>(null);
  const [consented, setConsented] = useState<string[]>([]);
  const [confirm, setConfirm] = useState(false);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    api.getSetting<string[]>("memoryConsent").then(
      (c) => setConsented(c ?? []),
      () => {},
    );
    api.memoryInputs(true).then(
      (raw) => setPending(prepareInputs(raw)),
      (e) => setError(errorMessage(e)),
    );
  }, []);
  useEffect(() => {
    if (!ready.some((p) => p.id === choice)) setChoice(ready[0]?.id ?? "");
  }, [ready, choice]);

  const provider = ready.find((p) => p.id === choice);
  const online = provider?.locality === "cloud";
  const needsConsent = online && !consented.includes(choice);
  const count = pending?.inputs.length ?? 0;
  const busy = progress !== null;

  const run = async () => {
    if (!provider || !pending) return;
    setError(null);
    setMessage(null);
    try {
      if (needsConsent) {
        if (!confirm) return setError("Please confirm before sending your messages to an online model.");
        const next = [...consented, provider.id];
        await api.setSetting("memoryConsent", next);
        setConsented(next);
      }
      abort.current = new AbortController();
      const signal = abort.current.signal;
      setProgress([0, memoryBatchCount(count)]);
      const facts = await extractFacts({
        providerId: provider.id,
        inputs: pending.inputs,
        known,
        run: (id, prompt) => {
          const runId = crypto.randomUUID();
          const cancel = () => void api.cancelRun(runId);
          signal.addEventListener("abort", cancel, { once: true });
          return api.runPrompt(id, prompt, { runId }).finally(() => signal.removeEventListener("abort", cancel));
        },
        onProgress: (d, t) => setProgress([d, t]),
        signal,
      });
      if (facts.length) await api.saveFacts(facts);
      await api.markMemoryProcessed(pending.inputs.map((i) => i.conversationId));
      setPending({ inputs: [], redactions: 0 });
      setMessage(facts.length ? `Found ${facts.length} new memories. Review them below.` : "Nothing new to remember.");
      onDone(facts.length);
    } catch (err) {
      if ((err as Error).name !== "AbortError") setError(errorMessage(err));
    } finally {
      setProgress(null);
      abort.current = null;
    }
  };

  return (
    <Card className="space-y-3 p-5" aria-label="Update memory">
      <div className="flex flex-wrap items-center gap-2">
        <Brain className="h-5 w-5" />
        <h2 className="font-semibold">Update memory</h2>
        <span className="text-sm text-muted-foreground">
          {pending === null
            ? "Checking…"
            : count === 0
              ? "All chats are already read."
              : `${count} new or changed chats to read.`}
        </span>
      </div>
      {ready.length === 0 ? (
        <p className="text-sm text-muted-foreground">Set up a model on the Apps &amp; import tab first.</p>
      ) : (
        <>
          <label className="flex items-center gap-2 text-sm">
            Model
            <select
              aria-label="Memory model"
              className="h-8 rounded-md border border-border bg-card px-2"
              value={choice}
              onChange={(e) => setChoice(e.target.value)}
              disabled={busy}
            >
              {ready.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            {provider && <LocalityBadge provider={provider} />}
          </label>
          {online && count > 0 && (
            <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
              <p className="flex gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>
                  For each of {count} chats, the title and <b>your own messages</b> (up to{" "}
                  {MEMORY_CHARS.toLocaleString()} characters; the AI&apos;s replies are never sent) go to{" "}
                  <b>{provider?.vendor}</b> in {memoryBatchCount(count)} requests. The privacy filter already removed{" "}
                  <b>{pending?.redactions ?? 0}</b> emails, phone numbers, keys and similar items.
                </span>
              </p>
              {needsConsent && (
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />I
                  understand, send them to {provider?.vendor}
                </label>
              )}
            </div>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
          {message && (
            <p className="text-sm" role="status">
              {message}
            </p>
          )}
          <div className="flex gap-2">
            <Button onClick={() => void run()} disabled={!provider || busy || count === 0}>
              {busy ? <Spinner /> : <Brain className="h-4 w-4" />}
              {busy ? `Reading… ${progress![0]} of ${progress![1]}` : "Update memory"}
            </Button>
            {busy && (
              <Button variant="outline" onClick={() => abort.current?.abort()}>
                Stop
              </Button>
            )}
          </div>
        </>
      )}
    </Card>
  );
}
