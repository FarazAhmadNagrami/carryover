import { History } from "lucide-react";
import { DAY_MS } from "@core/graph/timeline";
import { Button } from "@/components/ui";

interface Props {
  bounds: [number, number];
  /** Cutoff day (ms) or null for "now". */
  value: number | null;
  onChange: (day: number | null) => void;
  shown: number;
  total: number;
}

const fmt = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

/** Drag back in time to see what your AI history looked like on a given day. */
export function TimelineSlider({ bounds: [min, max], value, onChange, shown, total }: Props) {
  const days = Math.max(1, Math.round((max - min) / DAY_MS));
  const pos = value === null ? days : Math.round((value - min) / DAY_MS);
  return (
    <div className="flex items-center gap-3 rounded-md border border-border bg-card px-3 py-2 text-xs shadow-sm">
      <History className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
      <span className="w-24 shrink-0 text-muted-foreground">{fmt(min)}</span>
      <input
        type="range"
        aria-label="Timeline"
        min={0}
        max={days}
        value={pos}
        onChange={(e) => {
          const p = Number(e.target.value);
          onChange(p >= days ? null : min + p * DAY_MS);
        }}
        className="w-72 accent-current"
      />
      <span className="w-48 shrink-0">
        {value === null ? "Now" : `Up to ${fmt(value)}`} · {shown} of {total} chats
      </span>
      {value !== null && (
        <Button variant="ghost" size="sm" className="h-6 px-2" onClick={() => onChange(null)}>
          Now
        </Button>
      )}
    </div>
  );
}
