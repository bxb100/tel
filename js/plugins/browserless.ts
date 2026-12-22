import { env } from "../host.ts";
import type { TelegramChat } from "../native.ts";

const DEFAULT_URL =
  "https://production-sfo.browserless.io/stealth/bql?humanlike=true";
const DEFAULT_TIMEOUT_MS = 180_000;

export interface BrowserlessOptions {
  /** Browserless API token; falls back to `BROWSERLESS_TOKEN` env var. */
  token?: string;
  /** BQL (GraphQL) query or mutation. */
  query: string;
  /** Optional GraphQL operation name. */
  operationName?: string;
  /** Snake-case alias for `operationName`. */
  operation_name?: string;
  /** Endpoint URL; defaults to Browserless stealth BQL endpoint. */
  url?: string;
  /** Optional GraphQL variables object. */
  variables?: Record<string, unknown>;
  /** Optional `tg` chat handle; resolves Telegram MiniApp URLs in string variables. */
  tg?: Pick<TelegramChat, "resolveMiniApp">;
  /** Request timeout in milliseconds (defaults to 180000). */
  timeoutMs?: number;
}

export function appendToken(baseUrl: string, token: string): string {
  const url = new URL(baseUrl);
  url.searchParams.append("token", token);
  return url.toString();
}

export async function browserless<T = Record<string, unknown>>(
  options: BrowserlessOptions,
): Promise<T> {
  if (!options || typeof options !== "object") {
    throw new Error("browserless(options) requires an options object");
  }

  const token = options.token ?? env("BROWSERLESS_TOKEN");
  if (!token || !token.trim()) {
    throw new Error(
      "browserless token is required (pass options.token or set BROWSERLESS_TOKEN)",
    );
  }

  const query = options.query;
  if (!query || !query.trim()) {
    throw new Error("browserless query cannot be empty");
  }

  const operationName = options.operationName ?? options.operation_name ?? "";
  const baseUrl = options.url || DEFAULT_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let variables: Record<string, unknown> | undefined;
  if (options.variables && Object.keys(options.variables).length > 0) {
    variables = {};
    for (const [key, rawValue] of Object.entries(options.variables)) {
      if (options.tg && typeof rawValue === "string") {
        variables[key] = await options.tg.resolveMiniApp(rawValue);
      } else {
        variables[key] = rawValue;
      }
    }
  }

  const body: Record<string, unknown> = { query, operationName };
  if (variables) {
    body.variables = variables;
  }

  const requestUrl = appendToken(baseUrl, token);
  const response = await fetch(requestUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const payload = await response.text();
  console.debug(`browserless response: ${payload}`);

  if (!response.ok) {
    throw new Error(
      `browserless bql returned ${response.status}: ${payload}`,
    );
  }

  let json: { data?: T; errors?: unknown };
  try {
    json = JSON.parse(payload) as { data?: T; errors?: unknown };
  } catch (err) {
    throw new Error(`failed to parse browserless response as JSON: ${err}`);
  }

  if (json.errors) {
    throw new Error(
      `browserless bql returned errors: ${JSON.stringify(json.errors, null, 2)}`,
    );
  }

  return json.data as T;
}

export default browserless;
