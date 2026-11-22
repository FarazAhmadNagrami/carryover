import { HardDrive, RefreshCw } from "lucide-react";
import { isAvailable, unavailableReason } from "@core/providers/registry";
import type { ProviderInfo } from "@core/types";
import { Badge, Button, Spinner } from "@/components/ui";
import { cn } from "@/lib/utils";

/**
 * Only on-device models get a badge. Online apps are identified by name and
 * vendor; where a prompt goes is spelled out next to the Send / Judge buttons.
 */
export function LocalityBadge({ provider }: { provider: Pick<ProviderInfo, "locality" | "vendor"> }) {
  if (provider.locality !== "local") return null;
  return (
    <Badge variant="local" title="Runs on this computer. Nothing is sent anywhere.">
      <HardDrive className="h-3 w-3" aria-hidden /> Local
    </Badge>
  );
}

interface Props {
  providers: ProviderInfo[];
  selected: string[];
  onToggle: (id: string) => void;
  loading?: boolean;
  onRefresh?: () => void;
}

/** Checkbox list of models. Missing or signed-out ones are greyed out with the reason. */
export function ProviderPicker({ providers, selected, onToggle, loading, onRefresh }: Props) {
  return (
    <fieldset className="space-y-2">
      <div className="flex items-center justify-between">
        <legend className="text-sm font-medium">Models</legend>
        {onRefresh && (
          <Button variant="ghost" size="sm" onClick={onRefresh} disabled={loading} aria-label="Re-detect models">
            {loading ? <Spinner /> : <RefreshCw className="h-3.5 w-3.5" />}
            Detect
          </Button>
        )}
      </div>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {providers.map((p) => {
          const available = isAvailable(p);
          const reason = unavailableReason(p);
          const checked = selected.includes(p.id);
          return (
            <li key={p.id}>
              <label
                className={cn(
                  "flex h-full gap-3 rounded-lg border border-border p-3 transition-colors",
                  available ? "cursor-pointer hover:bg-accent" : "cursor-not-allowed opacity-55",
                  checked && "border-primary ring-1 ring-primary",
                )}
              >
                <input
                  type="checkbox"
                  className="mt-0.5 accent-current"
                  checked={checked}
                  disabled={!available}
                  onChange={() => onToggle(p.id)}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium">{p.label}</span>
                    <LocalityBadge provider={p} />
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {reason ?? [p.vendor, p.version].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
