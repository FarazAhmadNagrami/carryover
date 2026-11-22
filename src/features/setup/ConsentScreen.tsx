import { Globe, HardDrive, Scale, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Button, Card } from "@/components/ui";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/utils";

/** Bump when the notice changes materially; users are asked again. */
export const CONSENT_VERSION = 1;

export interface Consent {
  version: number;
  acceptedAt: string;
}

export const hasValidConsent = (c: Consent | null) => !!c && c.version >= CONSENT_VERSION;

const POINTS = [
  {
    icon: HardDrive,
    title: "Your data stays on this computer",
    body: "Imported chats, comparisons and settings are stored in a local database. Carryover has no server and no account.",
  },
  {
    icon: Globe,
    title: "Online apps see what you send them",
    body: "When you send a prompt to Claude Code, Codex or Gemini CLI, it goes to Anthropic, OpenAI or Google under their terms and your plan. Models marked Local never leave this computer.",
  },
  {
    icon: Scale,
    title: "Only official, permitted access",
    body: "Carryover uses each vendor's own CLI, official data exports and local files. It never scrapes or automates the Claude or ChatGPT websites. You remain responsible for following each provider's terms.",
  },
  {
    icon: ShieldCheck,
    title: "Agents run locked down",
    body: "CLIs run with tools disabled or read-only, in an empty folder, so a prompt can't read or change your files.",
  },
];

export function ConsentScreen({ onAccepted }: { onAccepted: (c: Consent) => void }) {
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const accept = async () => {
    const consent: Consent = {
      version: CONSENT_VERSION,
      acceptedAt: new Date().toISOString(),
    };
    try {
      await api.setSetting("consent", consent);
      onAccepted(consent);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <Card className="w-full max-w-2xl space-y-5 p-8">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Welcome to Carryover</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            One memory for all your AI tools. Before you start, here is how your data is handled.
          </p>
        </div>
        <ul className="space-y-4">
          {POINTS.map(({ icon: Icon, title, body }) => (
            <li key={title} className="flex gap-3">
              <Icon className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
              <div>
                <p className="text-sm font-medium">{title}</p>
                <p className="text-sm text-muted-foreground">{body}</p>
              </div>
            </li>
          ))}
        </ul>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />I understand and
          want to continue
        </label>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <Button onClick={accept} disabled={!checked} className="w-full">
          Continue to setup
        </Button>
      </Card>
    </div>
  );
}
