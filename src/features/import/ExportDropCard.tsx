import { FileUp, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { SOURCE_COLORS } from "@core/graph/build";
import { Card, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { cn, errorMessage } from "@/lib/utils";
import type { DateRange } from "@core/importers/range";
import { importExportFiles, type ExportImportResult } from "./importService";

function Dot({ color }: { color: string }) {
  return <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: color }} />;
}

/** Drop zone for official Claude / ChatGPT exports (.zip or conversations.json). */
export function ExportDropCard({ onImported, range = {} }: { onImported: () => void; range?: DateRange }) {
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
      setResult(await importExportFiles(api, files, range));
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
            {result.stats.inserted} new, {result.stats.updated} updated, {result.stats.unchanged} unchanged
            {result.outOfRange ? `, ${result.outOfRange} outside the dates` : ""}.
          </li>
        </ul>
      )}
    </Card>
  );
}
