import { Check, Pencil, Trash2, X } from "lucide-react";
import { useState } from "react";
import { SOURCE_COLORS, SOURCE_LABELS } from "@core/graph/build";
import { factWeight } from "@core/memory/insights";
import type { Fact } from "@core/memory/memory";
import { Badge, Button } from "@/components/ui";

interface Props {
  fact: Fact;
  onApprove?: () => void;
  onReject?: () => void;
  onDelete?: () => void;
  onEdit?: (text: string) => void;
  /** Show the time-decayed weight bar. */
  showWeight?: boolean;
}

export function FactRow({ fact, onApprove, onReject, onDelete, onEdit, showWeight }: Props) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(fact.text);
  const weight = factWeight(fact);
  return (
    <li className="group flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent/60">
      <div className="min-w-0 flex-1">
        {editing ? (
          <input
            autoFocus
            aria-label="Edit memory"
            className="h-7 w-full rounded border border-border bg-card px-2 text-sm"
            value={text}
            maxLength={300}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && text.trim()) {
                onEdit?.(text.trim());
                setEditing(false);
              }
              if (e.key === "Escape") setEditing(false);
            }}
          />
        ) : (
          <p className="text-sm">{fact.text}</p>
        )}
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
          <Badge>{fact.category}</Badge>
          {fact.sources.map((s) => (
            <span key={s} className="flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: SOURCE_COLORS[s] }} />
              {SOURCE_LABELS[s] ?? s}
            </span>
          ))}
          <span>· {fact.learnedAt.slice(0, 10)}</span>
          <span>
            · {fact.conversationIds.length} chat{fact.conversationIds.length === 1 ? "" : "s"}
          </span>
          {showWeight && (
            <span
              className="flex items-center gap-1"
              title="Confidence, fading as the fact gets older (half every 180 days)"
            >
              ·
              <span className="inline-block h-1.5 w-12 overflow-hidden rounded bg-muted">
                <span className="block h-full bg-primary" style={{ width: `${Math.round(weight * 100)}%` }} />
              </span>
              {Math.round(weight * 100)}%
            </span>
          )}
        </div>
      </div>
      <div className="flex shrink-0 gap-0.5">
        {onApprove && (
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-emerald-600"
            aria-label={`Keep: ${fact.text}`}
            onClick={onApprove}
          >
            <Check className="h-4 w-4" />
          </Button>
        )}
        {onReject && (
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-destructive"
            aria-label={`Reject: ${fact.text}`}
            onClick={onReject}
          >
            <X className="h-4 w-4" />
          </Button>
        )}
        {onEdit && !editing && (
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 opacity-0 group-hover:opacity-100"
            aria-label={`Edit: ${fact.text}`}
            onClick={() => setEditing(true)}
          >
            <Pencil className="h-3.5 w-3.5" />
          </Button>
        )}
        {onDelete && (
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 opacity-0 group-hover:opacity-100"
            aria-label={`Delete: ${fact.text}`}
            onClick={onDelete}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
    </li>
  );
}
