import { FileUp, FolderSearch, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { SOURCE_COLORS } from "@core/graph/build";
import { Button, Card, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { cn, errorMessage } from "@/lib/utils";
import {
  importClaudeCodeSessions,
  importExportFiles,
  type ClaudeCodeImportResult,
  type ExportImportResult,
} from "./importService";

export function ImportPage({ onImported }: { onImported: () => void }) {
  return (
    <div className="mx-auto grid max-w-5xl gap-5 p-6 md:grid-cols-2">
      <ClaudeCodeCard onImported={onImported} />
      <ExportDropCard onImported={onImported} />
      <p className="text-xs text-muted-foreground md:col-span-2">
        Imports only read files on this computer. Nothing is uploaded. Re-importing is safe: conversations are matched by
        their original id and only changed ones are updated.
      </p>
    </div>
  );
}

function Dot({ color }: { color: string }) {
  return <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: color }} />;
}

function ClaudeCodeCard({ onImported }: { onImported: () => void }) {
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [result, setResult] = useState<ClaudeCodeImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const scan = async (force: boolean) => {
    setBusy(true);
    setError(null);
    setResult(null);
    setProgress(null);
    try {
      setResult(await importClaudeCodeSessions(api, { force, onProgress: (d, t) => setProgress([d, t]) }));
      onImported();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="space-y-3 p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <Dot color={SOURCE_COLORS["claude-code"]} /> Claude Code sessions
      </h2>
      <p className="text-sm text-muted-foreground">
        Reads session files from <code className="text-xs">~/.claude/projects</code> directly. Only new or changed
        sessions are read.
      </p>
      <div className="flex gap-2">
        <Button onClick={() => scan(false)} disabled={busy}>
          {busy ? <Spinner /> : <FolderSearch className="h-4 w-4" />} Scan sessions
        </Button>
        <Button variant="outline" onClick={() => scan(true)} disabled={busy}>
          Re-import all
        </Button>
      </div>
      {progress && busy && (
        <progress className="w-full" value={progress[0]} max={progress[1]} aria-label="Import progress" />
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {result && (
        <p className="text-sm" role="status">
          {result.scanned === 0
            ? "Everything is up to date."
            : `Read ${result.scanned} file${result.scanned === 1 ? "" : "s"}: ${result.stats.inserted} new, ${result.stats.updated} updated` +
              (result.empty ? `, ${result.empty} empty skipped` : "") +
              (result.failed.length ? `, ${result.failed.length} failed` : "") +
              "."}
        </p>
      )}
    </Card>
  );
}

function ExportDropCard({ onImported }: { onImported: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ExportImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handle = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const files = await Promise.all(
        Array.from(list).map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
      );
      setResult(await importExportFiles(api, files));
      onImported();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="space-y-3 p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <Dot color={SOURCE_COLORS.claude} /> <Dot color={SOURCE_COLORS.chatgpt} /> Claude &amp; ChatGPT exports
      </h2>
      <p className="text-sm text-muted-foreground">
        Request your data from <b>Claude</b> (Settings → Privacy → Export data) or <b>ChatGPT</b> (Settings → Data
        controls → Export data), then drop the .zip here.
      </p>
      <div
        role="button"
        tabIndex={0}
        aria-label="Drop export files here or click to choose"
        onClick={() => input.current?.click()}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void handle(e.dataTransfer.files);
        }}
        className={cn(
          "flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 border-dashed border-border p-8 text-center text-sm text-muted-foreground transition-colors",
          dragging && "border-primary bg-accent",
        )}
      >
        {busy ? <Spinner /> : dragging ? <Upload className="h-6 w-6" /> : <FileUp className="h-6 w-6" />}
        <span>Drop .zip, conversations.json or .jsonl files, or click to choose</span>
        <input
          ref={input}
          type="file"
          multiple
          accept=".zip,.json,.jsonl"
          className="hidden"
          onChange={(e) => void handle(e.target.files)}
        />
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {result && (
        <ul className="space-y-1 text-sm" role="status">
          {result.files.map((f) => (
            <li key={f.name} className={f.error ? "text-destructive" : undefined}>
              {f.name.replace(/^.*[\\/](?=[^\\/]+\/)/, "")}: {f.error ?? `${f.count} conversations`}
            </li>
          ))}
          <li className="text-muted-foreground">
            {result.stats.inserted} new, {result.stats.updated} updated, {result.stats.unchanged} unchanged.
          </li>
        </ul>
      )}
    </Card>
  );
}
