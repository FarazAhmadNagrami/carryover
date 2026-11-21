import { MessageSquareQuote } from "lucide-react";
import { useRef, useState } from "react";
import { normalizeQuote } from "@core/explain/prompt";
import { Button } from "@/components/ui";

interface Props {
  text: string;
  /** When undefined, selection does nothing (e.g. while still streaming). */
  onExplain?: (quote: string) => void;
}

/**
 * Renders an answer. Selecting text inside it shows a floating "Explain"
 * button just above the selection.
 */
export function ExplainableText({ text, onExplain }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState<{ quote: string; top: number; left: number } | null>(null);

  const onMouseUp = () => {
    if (!onExplain || !ref.current) return;
    const sel = window.getSelection();
    const quote = normalizeQuote(sel?.toString() ?? "");
    if (!sel || sel.rangeCount === 0 || !quote) return setPending(null);
    const range = sel.getRangeAt(0);
    if (!ref.current.contains(range.commonAncestorContainer)) return setPending(null);

    const box = ref.current.getBoundingClientRect();
    const r = range.getBoundingClientRect();
    setPending({ quote, top: r.top - box.top - 36, left: Math.max(0, r.left - box.left) });
  };

  const explain = () => {
    if (!pending || !onExplain) return;
    onExplain(pending.quote);
    setPending(null);
    window.getSelection()?.removeAllRanges();
  };

  return (
    <div ref={ref} className="relative" onMouseUp={onMouseUp}>
      <div className="whitespace-pre-wrap break-words text-sm leading-relaxed">{text}</div>
      {pending && (
        <Button
          size="sm"
          className="absolute z-10 shadow-md"
          style={{ top: Math.max(-8, pending.top), left: pending.left }}
          // keep the text selection alive while clicking
          onMouseDown={(e) => e.preventDefault()}
          onClick={explain}
        >
          <MessageSquareQuote className="h-3.5 w-3.5" /> Explain
        </Button>
      )}
    </div>
  );
}
