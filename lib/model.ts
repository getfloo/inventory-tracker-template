import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { User } from "@/lib/identity";

// Model calls go through floo's endpoint and bill to the app's org, so there is no key
// to store: https://getfloo.com/docs/guides/models. The other models are listed there.
export const MODEL = "anthropic/claude-sonnet-5-5";

/** What one person's assistant may spend per UTC month, in dollars. */
const MONTHLY_LIMIT_PER_PERSON = "5.00";

// A deployed app proves who it is with a Google identity token, which lasts one hour.
// A laptop has none, so floo dev and floo run set FLOO_AI_API_KEY instead.
const TOKEN_LIFETIME_MS = 50 * 60 * 1000;
let cached: { token: string; expiresAt: number } | undefined;

/** The assistant cannot answer, for a reason worth telling the person. */
export class ModelUnavailable extends Error {}

async function identityToken(audience: string): Promise<string> {
  if (cached && cached.expiresAt > Date.now()) return cached.token;
  const url = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity"
    + `?audience=${encodeURIComponent(audience)}`;
  let response: Response;
  try {
    response = await fetch(url, { headers: { "Metadata-Flavor": "Google" }, cache: "no-store", signal: AbortSignal.timeout(5000) });
  } catch (error) {
    throw new ModelUnavailable("The assistant works only under floo dev or in the deployed app.", { cause: error });
  }
  if (!response.ok) throw new Error(`The metadata server answered ${response.status} for an identity token.`);
  cached = { token: await response.text(), expiresAt: Date.now() + TOKEN_LIFETIME_MS };
  return cached.token;
}

export async function modelClient(user: User): Promise<Anthropic> {
  const baseURL = process.env.FLOO_AI_BASE_URL;
  if (!baseURL) throw new ModelUnavailable("The assistant works only under floo dev or in the deployed app.");
  return new Anthropic({
    baseURL: baseURL.replace(/\/v1$/, ""), // the SDK adds /v1 itself
    apiKey: process.env.FLOO_AI_API_KEY || await identityToken(baseURL),
    defaultHeaders: { "X-Floo-Customer": user.id, "X-Floo-Customer-Limit": MONTHLY_LIMIT_PER_PERSON },
  });
}

const MESSAGES: Record<string, string> = {
  AI_CUSTOMER_LIMIT_REACHED: "You have reached this month's assistant limit. It resets on the 1st.",
  AI_NOT_ENABLED: "Model calls are not turned on for this app's floo organization yet.",
  PLAN_FEATURE_MODEL_CALLS: "This app's floo plan does not include model calls. They need the Enterprise plan.",
  PLAN_TRIAL_NO_MODEL_CALLS: "This app's floo plan does not include model calls. They need the Enterprise plan.",
  SPEND_AUTHORITY_EXHAUSTED: "This app's floo organization is out of credits.",
};

/** What to tell the person about a failed model call. */
export function modelErrorMessage(error: unknown): string {
  if (error instanceof ModelUnavailable) return error.message;
  if (error instanceof Anthropic.APIError) {
    const code = (error.error as { detail?: { code?: string } } | undefined)?.detail?.code;
    if (code && MESSAGES[code]) return MESSAGES[code];
    if (error instanceof Anthropic.RateLimitError) return "The assistant is busy. Try again in a moment.";
  }
  return "The assistant could not answer. Try again.";
}
