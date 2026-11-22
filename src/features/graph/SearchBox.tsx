import { Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import { SOURCE_COLORS } from "@core/graph/build";
import { snippetParts } from "@core/graph/timeline";
import { api, type SearchHit } from "@/lib/api";

interface Props {
  /** Called with the matching conversation ids (null when the box is empty). */
  onResults: (ids: number[] | null) => void;
  onOpen: (conversationId: number) => void;
}

/** Full-text search over every imported chat; results filter the graph. */
export function SearchBox({ onResults, onOpen }: Props) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits([]);
      onResults(null);
      return;
    }
    const t = setTimeout(() => {
      api.search(q).then(
        (h) => {
          setHits(h);
          onResults(h.map((x) => x.conversationId));
        },
        () => setHits([]),
      );
    }, 250);
    return () => clearTimeout(t);
  }, [query, onResults]);

  return (
    <div className="relative">
      <div className="flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-xs">
        <Search className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
        <input
          aria-label="Search chats"
          placeholder="Search all chats…"
          className="w-48 bg-transparent outline-none"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
        />
        {query && (
          <button aria-label="Clear search" onClick={() => setQuery("")}>
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {open && query.trim() && (
        <ul
          className="absolute left-0 top-9 z-20 max-h-80 w-96 overflow-y-auto rounded-md border border-border bg-card p-1 shadow-lg"
          aria-label="Search results"
        >
          {hits.length === 0 ? (
            <li className="px-2 py-1.5 text-xs text-muted-foreground">No chats match.</li>
          ) : (
            hits.slice(0, 20).map((h) => (
              <li key={h.conversationId}>
                <button
                  className="w-full rounded px-2 py-1.5 text-left hover:bg-accent"
                  onClick={() => {
                    onOpen(h.conversationId);
                    setOpen(false);
                  }}
                >
                  <span className="flex items-center gap-1.5 text-xs font-medium">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: SOURCE_COLORS[h.source] }} />
                    <span className="truncate">{h.title}</span>
                    <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">
                      {h.updatedAt.slice(0, 10)}
                    </span>
                  </span>
                  {h.snippet && (
                    <span className="mt-0.5 line-clamp-2 block text-[11px] text-muted-foreground">
                      {snippetParts(h.snippet).map((p, i) =>
                        p.hit ? (
                          <mark key={i} className="rounded bg-amber-400/30 px-0.5 text-foreground">
                            {p.text}
                          </mark>
                        ) : (
                          <span key={i}>{p.text}</span>
                        ),
                      )}
                    </span>
                  )}
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
