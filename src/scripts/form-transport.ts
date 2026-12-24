export const PRIMARY_RETRY_DELAYS_MS = [1000, 3000];
export const TURNSTILE_FIELD = "cf-turnstile-response";
export const OUTAGE_MESSAGE =
  "That did not send. Check your connection and try once more, or write to us from the repository page.";
export const DEFAULT_ERROR_MESSAGE = "That did not send. Please try again.";

export type Payload = Record<string, unknown>;
export type TransportDeps = {
  fetch?: typeof fetch | null;
  sleep?: (ms: number) => Promise<void>;
};
export type PrimaryResult = {
  status?: number;
  ok?: boolean;
  body?: unknown;
  networkError?: boolean;
};
export type Classification =
  | { kind: "success" }
  | { kind: "user-error"; message: string }
  | { kind: "outage" };
export type SubmitResult =
  | { outcome: "success" }
  | { outcome: "error"; message: string }
  | { outcome: "outage"; message: string };

export function classifyPrimaryResult(result: PrimaryResult | null): Classification {
  if (!result || result.networkError || !result.body || typeof result.body !== "object") {
    return { kind: "outage" };
  }
  const status = Number(result.status);
  const { sent, message, error } = result.body as Record<string, unknown>;
  if (status >= 200 && status < 300 && sent === true) return { kind: "success" };

  // A missing route is an outage even if it returns a JSON error.
  if (status >= 400 && status < 500 && status !== 404 &&
      (typeof message === "string" || typeof error === "string")) {
    return {
      kind: "user-error",
      message: typeof message === "string" && message ? message : DEFAULT_ERROR_MESSAGE,
    };
  }
  return { kind: "outage" };
}

async function postPrimary(endpoint: string, payload: Payload, request: typeof fetch): Promise<PrimaryResult | null> {
  try {
    const response = await request(endpoint, {
      method: "POST",
      headers: { Accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    return { status: response.status, body: await response.json() };
  } catch {
    return null; // Network failure or non-JSON response.
  }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function submitForm({ endpoint, payload, deps }: {
  endpoint: string;
  payload: Payload;
  deps?: TransportDeps;
}): Promise<SubmitResult> {
  const { fetch: request = typeof fetch === "function" ? fetch.bind(globalThis) : null } = deps ?? {};
  const sleep = deps?.sleep ?? defaultSleep;
  const outage = { outcome: "outage", message: OUTAGE_MESSAGE } as const;
  if (!endpoint || !request) return outage;

  for (let attempt = 0; attempt <= PRIMARY_RETRY_DELAYS_MS.length; attempt++) {
    if (attempt) await sleep(PRIMARY_RETRY_DELAYS_MS[attempt - 1]);
    const result = classifyPrimaryResult(await postPrimary(endpoint, payload, request));
    if (result.kind === "success") return { outcome: "success" };
    // After an outage a spent Turnstile token can cause a misleading 4xx.
    if (result.kind === "user-error") {
      return attempt === 0 ? { outcome: "error", message: result.message } : outage;
    }
  }
  return outage;
}
