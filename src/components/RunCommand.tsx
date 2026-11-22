import { Check, Copy, Play, Terminal } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { api, type ActionPlan, type RunAction } from "@/lib/api";
import { errorMessage } from "@/lib/utils";

/** Asks before anything runs, and shows exactly what will run and where. */
export function ConfirmRun({
  command,
  dir,
  notes,
  onCancel,
  onRun,
}: {
  command: string;
  dir?: string | null;
  notes: string[];
  onCancel: () => void;
  onRun: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-run-title"
        className="w-full max-w-md space-y-4 rounded-lg border border-border bg-card p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
      >
        <h2 id="confirm-run-title" className="flex items-center gap-2 font-semibold">
          <Terminal className="h-4 w-4" /> Run this command?
        </h2>
        <code className="block break-all rounded-md bg-muted px-3 py-2 text-sm">{command}</code>
        {dir && <p className="break-all text-xs text-muted-foreground">In folder: {dir}</p>}
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>It opens in a new terminal window on this computer, so you can see everything it does.</li>
          <li>The command comes from Carryover&apos;s built-in list; nothing else can run this way.</li>
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onCancel} autoFocus>
            Cancel
          </Button>
          <Button onClick={onRun}>
            <Play className="h-3.5 w-3.5" /> Run
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * A terminal command with Copy and Play. The host builds the command from its
 * allow-list (so what is shown is what runs), and Play asks for approval first.
 */
export function RunCommand({
  action,
  notes = [],
  onRan,
}: {
  action: RunAction;
  /** Extra lines for the approval dialog. */
  notes?: string[];
  /** Called after the command started (e.g. to copy a prompt to paste). */
  onRan?: (plan: ActionPlan) => void;
}) {
  const [plan, setPlan] = useState<ActionPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const key = JSON.stringify(action);

  useEffect(() => {
    setPlan(null);
    setError(null);
    api.actionPlan(JSON.parse(key) as RunAction).then(setPlan, (e) => setError(errorMessage(e)));
  }, [key]);

  if (error) return <p className="text-xs text-muted-foreground">{error}</p>;
  if (!plan?.command) return null;
  const command = plan.command;

  const run = async () => {
    setConfirming(false);
    try {
      const ran = await api.runAction(action);
      setStatus("Opened in a new terminal window.");
      onRan?.(ran);
    } catch (err) {
      setStatus(errorMessage(err));
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard can be unavailable; the command is still visible */
    }
  };

  return (
    <div className="min-w-0 flex-1 space-y-1">
      <div className="flex items-center gap-1 rounded bg-muted px-2 py-1">
        <code className="flex-1 truncate text-xs" title={plan.dir ? `${command}  (in ${plan.dir})` : command}>
          {command}
        </code>
        <Button variant="ghost" size="icon" className="h-6 w-6" onClick={copy} aria-label={`Copy: ${command}`}>
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 text-emerald-600"
          onClick={() => setConfirming(true)}
          aria-label={`Run: ${command}`}
          title="Run in a terminal (asks first)"
        >
          <Play className="h-3.5 w-3.5" />
        </Button>
      </div>
      {plan.dir && <p className="truncate text-[11px] text-muted-foreground">In folder: {plan.dir}</p>}
      {status && (
        <p role="status" className="text-xs text-muted-foreground">
          {status}
        </p>
      )}
      {confirming && (
        <ConfirmRun
          command={command}
          dir={plan.dir}
          notes={notes}
          onCancel={() => setConfirming(false)}
          onRun={() => void run()}
        />
      )}
    </div>
  );
}
