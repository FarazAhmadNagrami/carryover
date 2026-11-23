import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { Download, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { isDemo } from "@/lib/api";

/**
 * Checks the public GitHub releases once at startup. Updates are signed;
 * nothing is downloaded until the user presses "Update and restart".
 */
export function UpdateBanner() {
  const [update, setUpdate] = useState<Update | null>(null);
  const [state, setState] = useState<"idle" | "downloading" | "error">("idle");
  const [percent, setPercent] = useState(0);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    if (isDemo()) return;
    check()
      .then((u) => setUpdate(u))
      .catch(() => {}); // offline or no release yet: say nothing
  }, []);

  if (!update || hidden) return null;

  const install = async () => {
    setState("downloading");
    let total = 0;
    let got = 0;
    try {
      await update.downloadAndInstall((e) => {
        if (e.event === "Started") total = e.data.contentLength ?? 0;
        if (e.event === "Progress") {
          got += e.data.chunkLength;
          if (total) setPercent(Math.round((got / total) * 100));
        }
      });
      await relaunch();
    } catch {
      setState("error");
    }
  };

  return (
    <div className="flex items-center gap-3 border-b border-border bg-accent/60 px-6 py-2 text-sm" role="status">
      <Download className="h-4 w-4 shrink-0" />
      <span className="flex-1">
        {state === "error"
          ? "The update couldn't be installed. Try again, or download it from the website."
          : state === "downloading"
            ? `Downloading Carryover ${update.version}… ${percent ? `${percent}%` : ""}`
            : `Carryover ${update.version} is available.`}
      </span>
      {state !== "downloading" && (
        <Button size="sm" onClick={() => void install()}>
          {state === "error" ? "Try again" : "Update and restart"}
        </Button>
      )}
      {state === "idle" && (
        <button onClick={() => setHidden(true)} aria-label="Not now" className="rounded p-1 text-muted-foreground hover:bg-accent">
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
