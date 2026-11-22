import { Check, Copy, ExternalLink, X } from "lucide-react";
import { useState } from "react";
import { SOURCE_LABELS } from "@core/graph/build";
import type { ChatLink } from "@core/graph/links";
import type { ConversationSummary } from "@core/types";
import { Button } from "@/components/ui";
import { RunCommand } from "@/components/RunCommand";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/utils";

const WEB: Record<string, string> = { claude: "claude.ai", chatgpt: "chatgpt.com" };

/**
 * How to continue a carried-over chat inside the target app. Carryover can't
 * create a chat in another app, so it copies the opening message and opens the
 * app (a terminal for CLIs, the website for Claude and ChatGPT); you paste it.
 */
export function OpenInApp({ conv, link, onClose }: { conv: ConversationSummary; link: ChatLink; onClose: () => void }) {
  const app = SOURCE_LABELS[link.target];
  const [copied, setCopied] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const copy = async () => {
    if (!link.prompt) return false;
    try {
      await navigator.clipboard.writeText(link.prompt);
      setCopied(true);
      return true;
    } catch (err) {
      setStatus(errorMessage(err));
      return false;
    }
  };
  const cli = link.target === "claude-code" || link.target === "codex";

  return (
    <div className="space-y-2 border-b border-border bg-muted/40 p-4 text-sm" aria-label={`Open in ${app}`}>
      <div className="flex items-center gap-2">
        <ExternalLink className="h-4 w-4" />
        <h3 className="font-medium">Continue in {app}</h3>
        <Button variant="ghost" size="icon" className="ml-auto h-6 w-6" onClick={onClose} aria-label="Close">
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>
      {!link.prompt && (
        <p className="text-xs text-muted-foreground">
          No opening message was saved for this one. Carry the chat over again to write one, or just open {app}.
        </p>
      )}
      <ol className="list-decimal space-y-2 pl-5 text-xs">
        {link.prompt && (
          <li>
            <span className="mr-2">Copy the opening message (summary of &ldquo;{conv.title}&rdquo;).</span>
            <Button size="sm" variant="outline" className="h-6" onClick={() => void copy()}>
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} {copied ? "Copied" : "Copy"}
            </Button>
          </li>
        )}
        {cli ? (
          <li>
            Start {app}
            {conv.project ? " in the chat's project folder" : ""}:
            <div className="mt-1">
              <RunCommand
                action={{ kind: "openApp", app: link.target, conversationId: conv.id }}
                notes={[`It starts ${app} so you can paste the opening message and keep going.`]}
                onRan={() => void copy()}
              />
            </div>
          </li>
        ) : link.target in WEB ? (
          <li>
            <Button
              size="sm"
              variant="outline"
              className="h-6"
              onClick={async () => {
                await copy();
                try {
                  await api.runAction({ kind: "openApp", app: link.target });
                  setStatus(`Opened ${WEB[link.target]} in your browser.`);
                } catch (err) {
                  setStatus(errorMessage(err));
                }
              }}
            >
              <ExternalLink className="h-3 w-3" /> Open {WEB[link.target]}
            </Button>{" "}
            and start a new chat.
          </li>
        ) : (
          <li>Open {app} and start a new chat.</li>
        )}
        {link.prompt && <li>Paste with Ctrl+V and send. {app} picks up where you left off.</li>}
      </ol>
      {status && (
        <p role="status" className="text-xs text-muted-foreground">
          {status}
        </p>
      )}
    </div>
  );
}
