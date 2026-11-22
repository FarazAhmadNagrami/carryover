import { Check, Copy, Download, Info, LogIn, Play, Plus, RefreshCw, Terminal, Trash2 } from "lucide-react";
import { useState } from "react";
import { groupApps, importableApps, type AppStatus, type SetupStep } from "@core/apps/catalog";
import { SOURCE_COLORS } from "@core/graph/build";
import { endpointId, validateEndpoint, type LocalEndpoint } from "@core/providers/endpoint";
import type { ProviderInfo } from "@core/types";
import { Badge, Button, Card, Spinner } from "@/components/ui";
import { api, type SessionSource } from "@/lib/api";
import { cn, errorMessage } from "@/lib/utils";
import { ExportDropCard } from "../import/ExportDropCard";
import { BackupCard } from "./BackupCard";
import { importLocalSessions, type SessionImportResult } from "../import/importService";
import { dayEnd, dayStart, validateRange, type DateRange } from "@core/importers/range";
import { useSetupData } from "./useSetupData";

interface Props {
  providers: ProviderInfo[];
  refreshProviders: () => Promise<void>;
  dataVersion: number;
  onImported: () => void;
  autoSync: boolean;
  onAutoSyncChange: (enabled: boolean) => Promise<void>;
}

export function SetupPage({ providers, refreshProviders, dataVersion, onImported, autoSync, onAutoSyncChange }: Props) {
  const { apps, endpoints, loading, error, refresh, saveEndpoints } = useSetupData(
    providers,
    refreshProviders,
    dataVersion,
  );
  const groups = groupApps(apps);

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <div className="flex items-center gap-3">
        <div>
          <h1 className="text-xl font-semibold">Apps &amp; import</h1>
          <p className="text-sm text-muted-foreground">
            The AI tools found on this computer, what Carryover can do with each, and what to import.
          </p>
        </div>
        <Button variant="outline" className="ml-auto" onClick={() => void refresh()} disabled={loading}>
          {loading ? <Spinner /> : <RefreshCw className="h-4 w-4" />} Check again
        </Button>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}

      <ImportPicker
        apps={importableApps(apps)}
        onImported={onImported}
        autoSync={autoSync}
        onAutoSyncChange={onAutoSyncChange}
      />

      <Section title="Ready to use" apps={groups.ready} />
      <Section title="Installed, needs sign-in" apps={groups.signIn} tone="warning" />
      <Section title="Not installed" apps={groups.notInstalled} tone="muted" />
      <Section
        title="Found on this computer, not supported yet"
        apps={groups.unsupported}
        tone="muted"
        hint="We saw these apps, but they have no command-line mode or chat export Carryover can use without automating their windows."
      />

      <EndpointsCard endpoints={endpoints} onSave={saveEndpoints} />

      <BackupCard />
    </div>
  );
}

// ---------------------------------------------------------------- app lists

function Section({
  title,
  apps,
  tone,
  hint,
}: {
  title: string;
  apps: AppStatus[];
  tone?: "warning" | "muted";
  hint?: string;
}) {
  if (apps.length === 0) return null;
  return (
    <section aria-label={title} className="space-y-2">
      <h2 className={cn("text-sm font-semibold", tone === "warning" && "text-amber-600")}>
        {title} <span className="font-normal text-muted-foreground">· {apps.length}</span>
      </h2>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      <ul className="grid gap-2 md:grid-cols-2">
        {apps.map((a) => (
          <AppRow key={a.id} app={a} />
        ))}
      </ul>
    </section>
  );
}

function AppRow({ app }: { app: AppStatus }) {
  const color = app.history ? SOURCE_COLORS[app.history.source] : undefined;
  return (
    <li>
      <Card className={cn("h-full space-y-2 p-3", app.state === "unsupported" && "opacity-70")}>
        <div className="flex flex-wrap items-center gap-2">
          {color && <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} aria-hidden />}
          <span className="font-medium">{app.name}</span>
          <span className="text-xs text-muted-foreground">{app.vendor}</span>
          {app.state === "ready" && app.installed && (
            <Badge variant="local">
              <Check className="h-3 w-3" /> Installed
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {app.providerId && (
            <Badge>
              Answers prompts
              {app.provider?.version ? ` · ${app.provider.version}` : ""}
            </Badge>
          )}
          {app.history?.kind === "local" && (
            <Badge>
              {app.sessions ?? 0} local session{app.sessions === 1 ? "" : "s"}
            </Badge>
          )}
          {app.history?.kind === "export" && <Badge>Import via official export</Badge>}
          {app.imported > 0 && <Badge variant="local">{app.imported} imported</Badge>}
        </div>
        {app.state === "sign-in" && app.setup.signIn && (
          <Command
            app={app}
            step="signIn"
            icon={LogIn}
            label="Sign in, then press Check again"
            cmd={app.setup.signIn}
          />
        )}
        {app.state === "not-installed" && (
          <>
            {app.setup.install && (
              <Command app={app} step="install" icon={Download} label="Install" cmd={app.setup.install} />
            )}
            {app.setup.signIn && <Command app={app} step="signIn" icon={LogIn} label="Then" cmd={app.setup.signIn} />}
            {app.setup.installUrl && (
              <p className="text-xs text-muted-foreground">Or download: {app.setup.installUrl}</p>
            )}
          </>
        )}
        {app.state === "unsupported" && <p className="text-xs text-muted-foreground">{app.unsupportedReason}</p>}
        {app.limitation && (
          <p className="flex gap-1 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3 w-3 shrink-0" /> {app.limitation}
          </p>
        )}
      </Card>
    </li>
  );
}

/** The text to copy or run: drops trailing hints like "(then choose ...)". */
const plainCommand = (cmd: string) => cmd.replace(/\s+\(.*\)$/, "");

function Command({
  app,
  step,
  icon: Icon,
  label,
  cmd,
}: {
  app: AppStatus;
  step: SetupStep;
  icon: typeof Copy;
  label: string;
  cmd: string;
}) {
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const runnable = app.setup.runnable?.includes(step) ?? false;

  const run = async () => {
    setConfirming(false);
    try {
      await api.runSetupStep(app.id, step);
      setStatus("Opened in a new terminal window. When it finishes, press Check again.");
    } catch (err) {
      setStatus(errorMessage(err));
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(plainCommand(cmd));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard can be unavailable; the command is still visible */
    }
  };
  return (
    <div className="space-y-1">
      <p className="flex items-center gap-1 text-xs text-muted-foreground">
        <Icon className="h-3 w-3" /> {label}
      </p>
      <div className="flex items-center gap-2 rounded-md bg-muted px-2 py-1">
        <code className="flex-1 truncate text-xs">{cmd}</code>
        <Button variant="ghost" size="icon" className="h-6 w-6" onClick={copy} aria-label={`Copy: ${cmd}`}>
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        </Button>
        {runnable && (
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-emerald-600"
            onClick={() => setConfirming(true)}
            aria-label={`Run: ${plainCommand(cmd)}`}
          >
            <Play className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
      {status && (
        <p role="status" className="text-xs text-muted-foreground">
          {status}
        </p>
      )}
      {confirming && (
        <ConfirmRun appName={app.name} cmd={plainCommand(cmd)} onCancel={() => setConfirming(false)} onRun={run} />
      )}
    </div>
  );
}

/** Asks before anything runs, and shows exactly what will run. */
function ConfirmRun({
  appName,
  cmd,
  onCancel,
  onRun,
}: {
  appName: string;
  cmd: string;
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
        <code className="block rounded-md bg-muted px-3 py-2 text-sm">{cmd}</code>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>It opens in a new terminal window on this computer, so you can see everything it does.</li>
          <li>It comes from Carryover's built-in list for {appName}; nothing else can run this way.</li>
          <li>Installs use npm and download the official package. Sign-in may open your browser.</li>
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

// ---------------------------------------------------------------- import

function ImportPicker({
  apps,
  onImported,
  autoSync,
  onAutoSyncChange,
}: {
  apps: AppStatus[];
  onImported: () => void;
  autoSync: boolean;
  onAutoSyncChange: (enabled: boolean) => Promise<void>;
}) {
  const local = apps.filter((a) => a.history?.kind === "local");
  const hasExport = apps.some((a) => a.history?.kind === "export");
  const [selected, setSelected] = useState<string[] | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<{ name: string; result?: SessionImportResult; error?: string }[]>([]);

  const range: DateRange = { since: from ? dayStart(from) : undefined, until: to ? dayEnd(to) : undefined };

  // Default: everything that has sessions and hasn't been imported yet.
  const chosen = selected ?? local.filter((a) => a.imported === 0).map((a) => a.id);
  const toggle = (id: string) => setSelected(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);

  const run = async () => {
    const problem = validateRange(range);
    if (problem) return setError(problem);
    setError(null);
    setBusy(true);
    setResults([]);
    const out: typeof results = [];
    for (const app of local.filter((a) => chosen.includes(a.id))) {
      try {
        out.push({
          name: app.name,
          result: await importLocalSessions(api, app.history!.source as SessionSource, { range }),
        });
      } catch (err) {
        out.push({ name: app.name, error: errorMessage(err) });
      }
    }
    setResults(out);
    setBusy(false);
    onImported();
  };

  const dateField = "h-8 rounded-md border border-border bg-card px-2 text-sm";
  return (
    <section aria-label="Import history" className="grid gap-4 md:grid-cols-2">
      <Card className="space-y-3 p-5">
        <h2 className="font-semibold">Import from apps on this computer</h2>
        {local.length === 0 ? (
          <p className="text-sm text-muted-foreground">No local session history found yet.</p>
        ) : (
          <ul className="space-y-2">
            {local.map((a) => (
              <li key={a.id}>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={chosen.includes(a.id)} onChange={() => toggle(a.id)} />
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ background: SOURCE_COLORS[a.history!.source] }}
                    aria-hidden
                  />
                  <span className="font-medium">{a.name}</span>
                  <span className="text-muted-foreground">
                    {a.sessions} session{a.sessions === 1 ? "" : "s"}
                    {a.imported > 0 ? ` · ${a.imported} already imported` : ""}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <fieldset className="flex flex-wrap items-center gap-2 text-sm">
          <legend className="sr-only">Date range</legend>
          <span className="text-muted-foreground">Only chats active</span>
          <label className="flex items-center gap-1">
            from
            <input
              type="date"
              aria-label="From date"
              className={dateField}
              value={from}
              max={to || undefined}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label className="flex items-center gap-1">
            to
            <input
              type="date"
              aria-label="To date"
              className={dateField}
              value={to}
              min={from || undefined}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          {(from || to) && (
            <Button variant="ghost" size="sm" onClick={() => (setFrom(""), setTo(""))}>
              All time
            </Button>
          )}
        </fieldset>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <p className="text-xs text-muted-foreground">
          Files are read in place; only new or changed chats are imported. Chats outside the dates are skipped, not
          forgotten: widen the range later to bring them in. Nothing is uploaded.
        </p>
        <Button onClick={run} disabled={busy || chosen.length === 0}>
          {busy && <Spinner />} Import selected
        </Button>
        {results.map((r) => (
          <p key={r.name} role="status" className={cn("text-sm", r.error && "text-destructive")}>
            {r.name}:{" "}
            {r.error ??
              (r.result!.scanned === 0 && r.result!.outOfRange === 0
                ? "already up to date"
                : `${r.result!.stats.inserted} new, ${r.result!.stats.updated} updated` +
                  (r.result!.outOfRange ? `, ${r.result!.outOfRange} outside the dates` : "") +
                  (r.result!.failed.length ? `, ${r.result!.failed.length} failed` : ""))}
          </p>
        ))}
        <label className="flex items-start gap-2 border-t border-border pt-3 text-sm">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={autoSync}
            onChange={(e) => void onAutoSyncChange(e.target.checked).catch((err) => setError(errorMessage(err)))}
          />
          <span>
            <span className="font-medium">Keep imported apps in sync automatically</span>
            <span className="block text-xs text-muted-foreground">
              Watches their chat folders while Carryover is open and imports new or changed chats about 20 seconds after
              an app goes quiet. Uses file notifications, so it costs nothing while nothing changes.
            </span>
          </span>
        </label>
      </Card>
      {hasExport && <ExportDropCard onImported={onImported} range={range} />}
    </section>
  );
}

// ---------------------------------------------------------------- endpoints

function EndpointsCard({
  endpoints,
  onSave,
}: {
  endpoints: LocalEndpoint[];
  onSave: (e: LocalEndpoint[]) => Promise<void>;
}) {
  const [form, setForm] = useState({
    name: "",
    baseUrl: "http://127.0.0.1:1234/v1",
    model: "",
  });
  const [error, setError] = useState<string | null>(null);

  const add = async () => {
    const problem = validateEndpoint(form);
    const id = endpointId(form.name);
    if (problem) return setError(problem);
    if (endpoints.some((e) => e.id === id)) return setError("An endpoint with that name already exists.");
    try {
      await onSave([
        ...endpoints,
        {
          id,
          name: form.name.trim(),
          baseUrl: form.baseUrl.trim(),
          model: form.model.trim(),
        },
      ]);
      setForm({ ...form, name: "", model: "" });
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const field = "h-8 rounded-md border border-border bg-card px-2 text-sm";
  return (
    <section aria-label="Local models">
      <Card className="space-y-3 p-5">
        <div>
          <h2 className="font-semibold">Your own local models</h2>
          <p className="text-sm text-muted-foreground">
            Add any OpenAI-compatible server on this computer, such as LM Studio, llama.cpp, vLLM or your own fine-tuned
            model. It shows up as a Local model in Compare and as a judge.
          </p>
        </div>
        {endpoints.length > 0 && (
          <ul className="space-y-1">
            {endpoints.map((e) => (
              <li key={e.id} className="flex items-center gap-2 text-sm">
                <Badge variant="local">Local</Badge>
                <span className="font-medium">{e.name}</span>
                <span className="truncate text-muted-foreground">
                  {e.model} · {e.baseUrl}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="ml-auto h-7 w-7"
                  aria-label={`Remove ${e.name}`}
                  onClick={() => void onSave(endpoints.filter((x) => x.id !== e.id))}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <input
            className={cn(field, "w-36")}
            placeholder="Name (e.g. LM Studio)"
            aria-label="Endpoint name"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          <input
            className={cn(field, "w-64")}
            aria-label="Endpoint URL"
            value={form.baseUrl}
            onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
          />
          <input
            className={cn(field, "w-44")}
            placeholder="Model name"
            aria-label="Endpoint model"
            value={form.model}
            onChange={(e) => setForm({ ...form, model: e.target.value })}
          />
          <Button size="sm" onClick={() => void add()}>
            <Plus className="h-3.5 w-3.5" /> Add
          </Button>
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </Card>
    </section>
  );
}
