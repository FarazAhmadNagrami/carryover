import { ArrowRight, X } from "lucide-react";
import { useEffect, useState } from "react";
import { renderMemoryPack } from "@core/memory/insights";
import type { Fact } from "@core/memory/memory";
import { Button, Card, Spinner } from "@/components/ui";
import { api, type MemoryTarget } from "@/lib/api";
import { errorMessage } from "@/lib/utils";

export type TransferTarget = MemoryTarget | "clipboard";

export const TRANSFER_TARGETS: { id: TransferTarget; label: string; hint: string }[] = [
  { id: "claude-code", label: "Claude Code", hint: "CLAUDE.md" },
  { id: "codex", label: "Codex", hint: "AGENTS.md" },
  { id: "clipboard", label: "Claude / ChatGPT", hint: "copy to paste" },
];

interface Props {
  topic: string;
  conversationIds: number[];
  target: TransferTarget;
  onClose: () => void;
}

/** Preview and send the approved memories learned from one topic's chats. */
export function TransferDialog({ topic, conversationIds, target, onClose }: Props) {
  const [facts, setFacts] = useState<Fact[] | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const label = TRANSFER_TARGETS.find((t) => t.id === target)!.label;

  useEffect(() => {
    const ids = new Set(conversationIds);
    api.listFacts().then(
      (all) => setFacts(all.filter((f) => f.conversationIds.some((c) => ids.has(c)))),
      (e) => setError(errorMessage(e)),
    );
  }, [conversationIds]);

  const approved = facts?.filter((f) => f.status === "approved") ?? [];
  const pending = facts?.filter((f) => f.status === "pending").length ?? 0;
  const pack = renderMemoryPack(approved, { title: `Memory: ${topic}` });

  const send = async () => {
    try {
      if (target === "clipboard") {
        await navigator.clipboard.writeText(pack);
        setDone("Copied. Paste it into Claude or ChatGPT's memory / custom instructions.");
      } else {
        const path = await api.writeMemoryFile(target, pack);
        setDone(`Written to ${path} (a backup of the previous file was kept).`);
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <Card
        role="dialog"
        aria-label={`Send ${topic} to ${label}`}
        className="w-full max-w-lg space-y-3 p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2">
          <h2 className="flex items-center gap-2 font-semibold">
            {topic} <ArrowRight className="h-4 w-4" /> {label}
          </h2>
          <Button variant="ghost" size="icon" className="ml-auto h-7 w-7" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </Button>
        </div>
        {facts === null && !error ? (
          <Spinner />
        ) : approved.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No approved memories from this topic&apos;s chats yet.
            {pending > 0
              ? ` ${pending} are waiting for review on the Memory tab.`
              : " Update memory on the Memory tab first."}
          </p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              {approved.length} approved memories from {conversationIds.length} chats. Privacy-filtered;
              {target === "clipboard"
                ? " nothing is sent anywhere until you paste it."
                : " only Carryover's marked section of the file changes."}
            </p>
            <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap">{pack}</pre>
            {!done && (
              <Button onClick={() => void send()}>
                {target === "clipboard" ? "Copy memory" : `Write to ${label}`}
              </Button>
            )}
          </>
        )}
        {done && (
          <p className="text-sm" role="status">
            {done}
          </p>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
      </Card>
    </div>
  );
}
