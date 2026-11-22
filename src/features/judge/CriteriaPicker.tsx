import { Plus, X } from "lucide-react";
import { useState } from "react";
import { customCriterion, MAX_CRITERIA, MAX_INSTRUCTIONS, PRESET_CRITERIA } from "@core/judge/criteria";
import type { JudgeCriterion } from "@core/types";
import { Button, Textarea } from "@/components/ui";
import { cn } from "@/lib/utils";

interface Props {
  criteria: JudgeCriterion[];
  onChange: (next: JudgeCriterion[]) => void;
  instructions: string;
  onInstructionsChange: (text: string) => void;
  disabled?: boolean;
}

/** Choose what the judge scores: preset criteria, your own, and optional notes. */
export function CriteriaPicker({ criteria, onChange, instructions, onInstructionsChange, disabled }: Props) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const selected = new Set(criteria.map((c) => c.id));
  const custom = criteria.filter((c) => !PRESET_CRITERIA.some((p) => p.id === c.id));

  const toggle = (c: JudgeCriterion) => {
    setError(null);
    if (selected.has(c.id)) onChange(criteria.filter((x) => x.id !== c.id));
    else if (criteria.length >= MAX_CRITERIA) setError(`Pick at most ${MAX_CRITERIA} criteria.`);
    else onChange([...criteria, c]);
  };

  const add = () => {
    const res = customCriterion(name, criteria);
    if ("error" in res) return setError(res.error);
    onChange([...criteria, res.criterion]);
    setName("");
    setError(null);
  };

  const chip = "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors";
  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="mb-1 text-sm font-medium">What should the judge score?</legend>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Judging criteria">
        {PRESET_CRITERIA.map((c) => (
          <button
            key={c.id}
            type="button"
            aria-pressed={selected.has(c.id)}
            title={c.description}
            onClick={() => toggle(c)}
            className={cn(
              chip,
              selected.has(c.id)
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-card hover:bg-accent",
            )}
          >
            {c.label}
          </button>
        ))}
        {custom.map((c) => (
          <span key={c.id} className={cn(chip, "border-primary bg-primary text-primary-foreground")}>
            {c.label}
            <button type="button" aria-label={`Remove ${c.label}`} onClick={() => toggle(c)} className="opacity-80">
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
      </div>
      <div className="flex gap-2">
        <input
          aria-label="Your own criterion"
          placeholder="Add your own, e.g. Good for interviews"
          className="h-8 flex-1 rounded-md border border-border bg-card px-2 text-sm"
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), add())}
        />
        <Button type="button" variant="outline" size="sm" onClick={add}>
          <Plus className="h-3.5 w-3.5" /> Add
        </Button>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
      <Textarea
        aria-label="Notes for the judge"
        rows={2}
        maxLength={MAX_INSTRUCTIONS}
        placeholder="Optional notes for the judge, e.g. 'I'm a beginner, prefer answers I can follow step by step'"
        value={instructions}
        onChange={(e) => onInstructionsChange(e.target.value)}
      />
    </fieldset>
  );
}
