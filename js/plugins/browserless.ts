import type { TelegramChat } from "../native.ts";
import {
  extractWebViewSource,
  withWebViewKeepAlive,
  type WebViewKeepAliveOptions,
  type WebViewSource,
} from "./webview.ts";

const DEFAULT_URL = "https://production-sfo.browserless.io/stealth/bql?humanlike=true";
const DEFAULT_TIMEOUT_MS = 180_000;

export type BrowserlessTg = Pick<TelegramChat, "resolveMiniApp"> & Partial<Pick<TelegramChat, "prolongWebView">>;

export interface BrowserlessConfig {
  /** Browserless API token (required). */
  token: string;
  /** Default endpoint URL; defaults to Browserless stealth BQL endpoint. */
  url?: string;
  /** Default request timeout in milliseconds (defaults to 180000). */
  timeoutMs?: number;
  /** Optional bound `tg` handle for automatic MiniApp URL resolution and WebView keep-alive. */
  tg?: BrowserlessTg;
}

export interface BrowserlessQueryOptions {
  /** BQL (GraphQL) query or mutation. */
  query: string;
  /** Optional GraphQL operation name. */
  operationName?: string;
  /** Snake-case alias for `operationName`. */
  operation_name?: string;
  /** Endpoint URL override (e.g. `reconnect.browserQLEndpoint`). */
  url?: string;
  /** Optional GraphQL variables object. */
  variables?: Record<string, unknown>;
  /** Optional `tg` chat handle override; resolves Telegram MiniApp URLs in string variables. */
  tg?: Pick<TelegramChat, "resolveMiniApp">;
  /** Request timeout override in milliseconds. */
  timeoutMs?: number;
}

export interface WebAppOpenOptions extends Omit<BrowserlessQueryOptions, "tg"> {
  /** Optional `tg` chat handle for MiniApp resolution and `prolongWebView` keep-alive. */
  tg?: Pick<TelegramChat, "resolveMiniApp" | "prolongWebView">;
  /** Variable name to bind the WebApp URL to (defaults to `"url"`). */
  urlVariable?: string;
  /** Keep-alive configuration when `queryId` and `tg` are present; set `false` to disable. */
  keepAlive?: boolean | WebViewKeepAliveOptions;
}

export interface BrowserlessFn {
  <T = Record<string, unknown>>(options: BrowserlessQueryOptions): Promise<T>;
  readonly url: string;
  readonly timeoutMs: number;
  openWebApp<T = Record<string, unknown>>(source: WebViewSource, options: WebAppOpenOptions): Promise<T>;
  bind(tg: Pick<TelegramChat, "resolveMiniApp" | "prolongWebView">): BrowserlessFn;
}

export interface WebAppBrowserlessOptions extends WebAppOpenOptions {
  browserless: BrowserlessFn;
}

export function appendToken(baseUrl: string, token: string): string {
  const url = new URL(baseUrl);
  url.searchParams.append("token", token);
  return url.toString();
}

/**
 * Creates a callable Browserless BQL lambda instance configured with explicit credentials.
 */
export function createBrowserless(config: BrowserlessConfig): BrowserlessFn {
  if (!config || typeof config !== "object") {
    throw new Error("createBrowserless(config) requires a config object");
  }

  const token = config.token?.trim();
  if (!token) {
    throw new Error("browserless token is required in createBrowserless({ token })");
  }

  const defaultUrl = config.url || DEFAULT_URL;
  const defaultTimeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const boundTg = config.tg;

  const queryFn = async <T = Record<string, unknown>>(options: BrowserlessQueryOptions): Promise<T> => {
    if (!options || typeof options !== "object") {
      throw new Error("browserless(options) requires an options object");
    }

    const query = options.query;
    if (!query || !query.trim()) {
      throw new Error("browserless query cannot be empty");
    }

    const operationName = options.operationName ?? options.operation_name ?? "";
    const baseUrl = options.url || defaultUrl;
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
    const tg = options.tg ?? boundTg;

    let variables: Record<string, unknown> | undefined;
    if (options.variables && Object.keys(options.variables).length > 0) {
      variables = {};
      for (const [key, rawValue] of Object.entries(options.variables)) {
        if (tg && typeof rawValue === "string") {
          variables[key] = await tg.resolveMiniApp(rawValue);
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
      throw new Error(`browserless bql returned ${response.status}: ${payload}`);
    }

    let json: { data?: T; errors?: unknown };
    try {
      json = JSON.parse(payload) as { data?: T; errors?: unknown };
    } catch (err) {
      throw new Error(`failed to parse browserless response as JSON: ${String(err)}`);
    }

    if (json.errors) {
      throw new Error(`browserless bql returned errors: ${JSON.stringify(json.errors, null, 2)}`);
    }

    return json.data as T;
  };

  const openWebApp = async <T = Record<string, unknown>>(
    source: WebViewSource,
    options: WebAppOpenOptions,
  ): Promise<T> => {
    const { url: rawUrl, queryId } = extractWebViewSource(source);
    const { tg, urlVariable = "url", keepAlive = true, variables, ...rest } = options;
    const effectiveTg = tg ?? boundTg;

    const resolvedUrl = effectiveTg ? await effectiveTg.resolveMiniApp(rawUrl) : rawUrl;
    const mergedVariables = {
      ...variables,
      [urlVariable]: resolvedUrl,
    };

    const runBql = () =>
      queryFn<T>({
        ...rest,
        tg: effectiveTg,
        variables: mergedVariables,
      });

    if (keepAlive !== false && queryId && effectiveTg && typeof effectiveTg.prolongWebView === "function") {
      const keepAliveOpts = typeof keepAlive === "object" ? keepAlive : {};
      return await withWebViewKeepAlive(
        { prolongWebView: effectiveTg.prolongWebView.bind(effectiveTg) },
        queryId,
        runBql,
        keepAliveOpts,
      );
    }

    return await runBql();
  };

  const bind = (tg: Pick<TelegramChat, "resolveMiniApp" | "prolongWebView">): BrowserlessFn =>
    createBrowserless({
      token,
      url: defaultUrl,
      timeoutMs: defaultTimeoutMs,
      tg,
    });

  return Object.assign(queryFn, {
    url: defaultUrl,
    timeoutMs: defaultTimeoutMs,
    openWebApp,
    bind,
  });
}

/**
 * Mode 2 (Dynamic Browser): Launches a WebView/MiniApp URL in Browserless BQL
 * using the provided `BrowserlessFn` instance.
 */
export async function openWebAppInBrowserless<T = Record<string, unknown>>(
  source: WebViewSource,
  options: WebAppBrowserlessOptions,
): Promise<T> {
  const { browserless, ...rest } = options;
  return await browserless.openWebApp<T>(source, rest);
}

export default createBrowserless;
