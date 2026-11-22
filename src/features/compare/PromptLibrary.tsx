import { BookMarked, Save, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { api, type SavedPrompt } from "@/lib/api";
import { errorMessage } from "@/lib/utils";

interface Props {
  /** Current prompt text (what "Save" stores). */
  prompt: string;
  /** Load a saved prompt into the prompt box. */
  onUse: (text: string) => void;
}

/** Save good prompts and rerun them later on any models. */
export function PromptLibrary({ prompt, onUse }: Props) {
  const [prompts, setPrompts] = useState<SavedPrompt[]>([]);
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const reload = () => api.listPrompts().then(setPrompts, () => {});
  useEffect(() => {
    void reload();
  }, []);

  const save = async () => {
    try {
      await api.savePrompt(name || prompt.split("\n")[0]!.slice(0, 60), prompt);
      setNaming(false);
      setName("");
      setError(null);
      await reload();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <div className="relative flex items-center gap-2">
      <Button variant="outline" size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <BookMarked className="h-3.5 w-3.5" /> Library{prompts.length ? ` · ${prompts.length}` : ""}
      </Button>
      {naming ? (
        <span className="flex items-center gap-1">
          <input
            autoFocus
            aria-label="Prompt name"
            placeholder="Name this prompt"
            className="h-8 w-44 rounded-md border border-border bg-card px-2 text-xs"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void save();
              if (e.key === "Escape") setNaming(false);
            }}
          />
          <Button size="sm" onClick={() => void save()}>
            Save
          </Button>
        </span>
      ) : (
        <Button variant="ghost" size="sm" disabled={!prompt.trim()} onClick={() => setNaming(true)}>
          <Save className="h-3.5 w-3.5" /> Save prompt
        </Button>
      )}
      {error && <span className="text-xs text-destructive">{error}</span>}
      {open && (
        <ul
          aria-label="Saved prompts"
          className="absolute left-0 top-10 z-20 max-h-72 w-96 overflow-y-auto rounded-md border border-border bg-card p-1 shadow-lg"
        >
          {prompts.length === 0 && (
            <li className="px-2 py-1.5 text-xs text-muted-foreground">
              No saved prompts yet. Type one and press Save prompt.
            </li>
          )}
          {prompts.map((p) => (
            <li key={p.id} className="group flex items-start gap-1 rounded hover:bg-accent">
              <button
                className="min-w-0 flex-1 px-2 py-1.5 text-left"
                onClick={() => {
                  onUse(p.text);
                  setOpen(false);
                }}
              >
                <span className="block truncate text-xs font-medium">{p.name}</span>
                <span className="block truncate text-[11px] text-muted-foreground">{p.text}</span>
              </button>
              <Button
                variant="ghost"
                size="icon"
                className="mt-1 h-6 w-6 opacity-0 group-hover:opacity-100"
                aria-label={`Delete ${p.name}`}
                onClick={() => void api.deletePrompt(p.id).then(reload)}
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
