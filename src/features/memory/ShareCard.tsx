import { Check, Copy, FileText, Plug, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { renderMemoryPack } from "@core/memory/insights";
import type { Fact } from "@core/memory/memory";
import { Button, Card } from "@/components/ui";
import { RunCommand } from "@/components/RunCommand";
import { api, type McpInfo, type MemoryFileStatus, type MemoryTarget } from "@/lib/api";
import { errorMessage } from "@/lib/utils";

const TARGETS: { id: MemoryTarget; name: string; file: string }[] = [
  { id: "claude-code", name: "Claude Code", file: "CLAUDE.md" },
  { id: "codex", name: "Codex", file: "AGENTS.md" },
];

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          },
          () => {},
        )
      }
    >
      {done ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {label}
    </Button>
  );
}

/**
 * Put approved memories into another app: a managed section in Claude Code's
 * CLAUDE.md / Codex's AGENTS.md (preview first, can be removed), the clipboard
 * for Claude and ChatGPT on the web, or live via the MCP server.
 */
export function ShareCard({ facts, pack, title }: { facts: Fact[]; pack?: string; title?: string }) {
  const text = pack ?? renderMemoryPack(facts, { title });
  const approved = facts.filter((f) => f.status === "approved").length;
  const [status, setStatus] = useState<Partial<Record<MemoryTarget, MemoryFileStatus>>>({});
  const [preview, setPreview] = useState<MemoryTarget | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [mcp, setMcp] = useState<McpInfo | null>(null);

  const refresh = () =>
    Promise.all(TARGETS.map(async (t) => [t.id, await api.memoryFileStatus(t.id)] as const)).then(
      (pairs) => setStatus(Object.fromEntries(pairs)),
      () => {},
    );
  useEffect(() => {
    void refresh();
    api.mcpInfo().then(setMcp, () => {});
  }, []);

  const write = async (target: MemoryTarget) => {
    try {
      const path = await api.writeMemoryFile(target, text);
      setMessage(`Updated ${path}. A backup of the previous file was saved next to it.`);
      setPreview(null);
      await refresh();
    } catch (err) {
      setMessage(errorMessage(err));
    }
  };
  const remove = async (target: MemoryTarget) => {
    await api.removeMemorySection(target).catch((e) => setMessage(errorMessage(e)));
    setMessage("Removed the Carryover section. The rest of the file is unchanged.");
    await refresh();
  };

  const server = mcp?.serverPath ?? "<path to carryover-mcp>";
  const desktopConfig = JSON.stringify({ mcpServers: { carryover: { command: server } } }, null, 2);

  return (
    <Card className="space-y-4 p-5" aria-label="Share memory">
      <div>
        <h2 className="font-semibold">Share with your apps</h2>
        <p className="text-sm text-muted-foreground">
          Only <b>approved</b> memories are shared ({approved}). Everything shared is privacy-filtered again.
        </p>
      </div>

      <ul className="space-y-2">
        {TARGETS.map((t) => {
          const st = status[t.id];
          return (
            <li key={t.id} className="rounded-md border border-border p-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <FileText className="h-4 w-4" />
                <span className="font-medium">{t.name}</span>
                <span className="text-xs text-muted-foreground">{st?.path ?? t.file}</span>
                <span className="ml-auto flex gap-1.5">
                  <Button size="sm" variant="outline" onClick={() => setPreview(preview === t.id ? null : t.id)}>
                    {preview === t.id ? "Hide preview" : st?.section ? "Update…" : "Add…"}
                  </Button>
                  {st?.section && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void remove(t.id)}
                      aria-label={`Remove from ${t.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Remove
                    </Button>
                  )}
                </span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {st?.section ? "Carryover section is present." : "No Carryover section yet."} Only the marked Carryover
                section is ever changed; a backup is kept.
              </p>
              {preview === t.id && (
                <div className="mt-2 space-y-2">
                  <pre className="max-h-56 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap">
                    {text}
                  </pre>
                  <Button size="sm" onClick={() => void write(t.id)} disabled={approved === 0 && !pack}>
                    Write to {t.file}
                  </Button>
                </div>
              )}
            </li>
          );
        })}
        <li className="rounded-md border border-border p-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Copy className="h-4 w-4" />
            <span className="font-medium">Claude &amp; ChatGPT (web and desktop)</span>
            <span className="ml-auto">
              <CopyButton text={text} label="Copy memory" />
            </span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Paste into Claude (Settings → Profile → personal preferences) or ChatGPT (Settings → Personalization →
            Custom instructions or Memory).
          </p>
        </li>
      </ul>

      <div className="space-y-2 rounded-md border border-border p-3 text-sm">
        <div className="flex items-center gap-2">
          <Plug className="h-4 w-4" />
          <span className="font-medium">Live access with MCP</span>
        </div>
        <p className="text-xs text-muted-foreground">
          Lets Claude Code, Codex and Claude Desktop ask Carryover for your approved memories whenever they need them.
          They see approved facts and chat titles only, never message text.
          {mcp &&
            !mcp.serverPath &&
            " The carryover-mcp program wasn't found next to the app; build it with `cargo build --bin carryover-mcp`."}
        </p>
        {mcp?.serverPath &&
          (
            [
              { label: "Claude Code", client: "claude-code" },
              { label: "Codex", client: "codex" },
            ] as const
          ).map((x) => (
            <div key={x.label} className="flex items-start gap-2">
              <span className="w-24 shrink-0 pt-1 text-xs">{x.label}</span>
              <RunCommand
                action={{ kind: "mcpAdd", client: x.client }}
                notes={[
                  `It registers Carryover's memory server with ${x.label}. Remove it any time with "${x.client === "codex" ? "codex" : "claude"} mcp remove carryover".`,
                ]}
              />
            </div>
          ))}
        <div className="flex items-start gap-2">
          <span className="w-24 shrink-0 text-xs">Claude Desktop</span>
          <pre className="flex-1 overflow-x-auto rounded bg-muted px-2 py-1 text-xs">{desktopConfig}</pre>
          <CopyButton text={desktopConfig} label="Copy" />
        </div>
        <p className="text-xs text-muted-foreground">
          For Claude Desktop, add this to claude_desktop_config.json (Settings → Developer → Edit config).
          ChatGPT&apos;s apps can&apos;t connect to local MCP servers; use Copy memory instead.
        </p>
      </div>
      {message && (
        <p className="text-sm" role="status">
          {message}
        </p>
      )}
    </Card>
  );
}
