import { isValidModelName } from "./registry";

/** A user-configured OpenAI-compatible server (LM Studio, llama.cpp, vLLM, a fine-tuned model…). */
export interface LocalEndpoint {
  id: string;
  name: string;
  /** Base URL up to and including /v1, e.g. http://127.0.0.1:1234/v1 */
  baseUrl: string;
  model: string;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Endpoints are labelled "Local", so they must actually be on this computer.
 * Returns an error message, or null when valid. The host enforces the same rule.
 */
export function validateEndpoint(e: Pick<LocalEndpoint, "name" | "baseUrl" | "model">): string | null {
  if (!e.name.trim()) return "Give it a name.";
  if (e.name.trim().length > 40) return "Name is too long.";
  let url: URL;
  try {
    url = new URL(e.baseUrl.trim());
  } catch {
    return "Enter a full URL, like http://127.0.0.1:1234/v1";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "URL must start with http:// or https://";
  if (!LOOPBACK.has(url.hostname)) return "Only servers on this computer (localhost / 127.0.0.1) are allowed.";
  if (url.username || url.password) return "Don't put credentials in the URL.";
  if (!isValidModelName(e.model.trim())) return "Enter the model name your server expects.";
  return null;
}

/** Stable id from the name: "LM Studio" -> "endpoint:lm-studio". */
export function endpointId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `endpoint:${slug || "local"}`;
}
