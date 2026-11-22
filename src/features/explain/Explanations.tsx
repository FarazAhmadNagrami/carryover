import { X } from "lucide-react";
import { Button, Spinner } from "@/components/ui";

export interface Explanation {
  id: string;
  quote: string;
  status: "running" | "done" | "error";
  answer: string;
  error?: string;
  /** Model that wrote the explanation. */
  by?: string;
}

/** The selected line as a quote, with the explanation underneath. */
export function Explanations({ items, onRemove }: { items: Explanation[]; onRemove: (id: string) => void }) {
  if (items.length === 0) return null;
  return (
    <ul className="mt-4 space-y-3 border-t border-border pt-3" aria-label="Explanations">
      {items.map((e) => (
        <li key={e.id} className="group rounded-md bg-muted/60 p-3">
          <div className="flex items-start gap-2">
            <blockquote className="flex-1 border-l-2 border-primary/50 pl-2 text-xs italic text-muted-foreground">
              “{e.quote}”
            </blockquote>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 opacity-0 group-hover:opacity-100"
              aria-label="Remove explanation"
              onClick={() => onRemove(e.id)}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
          <div className="mt-2 whitespace-pre-wrap text-sm">
            {e.status === "running" && (
              <span className="inline-flex items-center gap-2 text-muted-foreground">
                <Spinner /> Explaining…
              </span>
            )}
            {e.status === "done" && e.answer}
            {e.status === "done" && e.by && (
              <span className="mt-1 block text-[10px] text-muted-foreground">Explained by {e.by}</span>
            )}
            {e.status === "error" && <span className="text-destructive">{e.error}</span>}
          </div>
        </li>
      ))}
    </ul>
  );
}
