import { Archive, Lock, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { Button, Card, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/utils";

const MIN = 8;

/** Encrypted backup of everything, and restore from one. */
export function BackupCard() {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState<"backup" | "restore" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [restorePw, setRestorePw] = useState("");
  const [confirmRestore, setConfirmRestore] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const backup = async () => {
    setError(null);
    setMessage(null);
    if (pw.length < MIN) return setError(`Use a password of at least ${MIN} characters.`);
    if (pw !== pw2) return setError("The passwords don't match.");
    setBusy("backup");
    try {
      const r = await api.createBackup(pw);
      setMessage(
        `Saved ${(r.bytes / 1024 / 1024).toFixed(1)} MB to ${r.path}. Keep the password safe: without it the backup can't be opened.`,
      );
      setPw("");
      setPw2("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const restore = async () => {
    if (!file) return;
    setError(null);
    setBusy("restore");
    try {
      await api.restoreBackup(new Uint8Array(await file.arrayBuffer()), restorePw);
      setMessage("Restored. Reloading…");
      setTimeout(() => window.location.reload(), 800);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(null);
    }
  };

  const field = "h-8 rounded-md border border-border bg-card px-2 text-sm";
  return (
    <Card className="space-y-4 p-5">
      <section aria-label="Encrypted backup" className="space-y-2">
        <h2 className="flex items-center gap-2 font-semibold">
          <Lock className="h-4 w-4" /> Encrypted backup
        </h2>
        <p className="text-sm text-muted-foreground">
          All your chats, memories, comparisons and settings in one file, locked with your password (Argon2id +
          XChaCha20-Poly1305). Saved to your Downloads folder.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="password"
            aria-label="Backup password"
            placeholder="Password"
            className={field}
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            autoComplete="new-password"
          />
          <input
            type="password"
            aria-label="Repeat password"
            placeholder="Repeat password"
            className={field}
            value={pw2}
            onChange={(e) => setPw2(e.target.value)}
            autoComplete="new-password"
          />
          <Button size="sm" onClick={() => void backup()} disabled={busy !== null}>
            {busy === "backup" ? <Spinner /> : <Archive className="h-3.5 w-3.5" />} Create backup
          </Button>
        </div>
      </section>

      <section aria-label="Restore from backup" className="space-y-2 border-t border-border pt-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Upload className="h-4 w-4" /> Restore from a backup
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => input.current?.click()} disabled={busy !== null}>
            {file ? file.name : "Choose .carryover file"}
          </Button>
          <input
            ref={input}
            type="file"
            accept=".carryover"
            className="hidden"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
          <input
            type="password"
            aria-label="Restore password"
            placeholder="Backup password"
            className={field}
            value={restorePw}
            onChange={(e) => setRestorePw(e.target.value)}
            autoComplete="current-password"
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!file || !restorePw || busy !== null}
            onClick={() => setConfirmRestore(true)}
          >
            Restore…
          </Button>
        </div>
        {confirmRestore && (
          <div
            role="alertdialog"
            aria-label="Replace your data?"
            className="space-y-2 rounded-md border border-red-500/40 bg-red-500/10 p-3 text-sm"
          >
            <p className="font-medium">Replace your current data with this backup?</p>
            <p className="text-xs text-muted-foreground">
              Your current database is kept next to it as carryover.db.before-restore, so this can be undone by hand.
            </p>
            <div className="flex gap-2">
              <Button size="sm" variant="destructive" onClick={() => (setConfirmRestore(false), void restore())}>
                {busy === "restore" && <Spinner />} Restore
              </Button>
              <Button size="sm" variant="outline" onClick={() => setConfirmRestore(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </section>

      {message && (
        <p className="text-sm" role="status">
          {message}
        </p>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </Card>
  );
}
