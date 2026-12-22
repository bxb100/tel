import type {
  ClickResult,
  TelegramChat,
  WebViewResult,
} from "../native.ts";
import { browserless, type BrowserlessOptions } from "./browserless.ts";

export type WebViewSource = string | ClickResult | WebViewResult;

export interface WebAppUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_premium?: boolean;
  allows_write_to_pm?: boolean;
  photo_url?: string;
  [key: string]: unknown;
}

export interface ParsedWebAppUrl {
  /** Full signed launch URL (including `#tgWebAppData=...`). */
  url: string;
  /** Launch URL without the `#...` fragment. */
  baseUrl: string;
  /** Origin of the WebApp (e.g. `https://app.example.com`). */
  origin: string;
  /** Raw `tgWebAppData` (`initData`) string used for Telegram WebApp HMAC auth. */
  initData: string;
  /** Decoded key/value pairs inside `initData` (`query_id`, `user`, `auth_date`, `hash`, ...). */
  params: Record<string, string>;
  /** WebView `query_id` if present in `initData` or the launch result. */
  queryId?: string;
  /** Parsed `user` JSON object from `initData`, if present. */
  user?: WebAppUser;
  version?: string;
  platform?: string;
  themeParams?: Record<string, unknown>;
}

export interface WebAppClientOptions {
  /** Base URL for relative request paths (defaults to the WebApp origin). */
  baseUrl?: string;
  /** Header used to attach `initData` (defaults to `"Authorization"`). */
  authHeader?: string;
  /** Prefix placed before `initData` (defaults to `"tma"`, pass `""` for raw initData). */
  authScheme?: string;
  /** Extra default headers (or a factory receiving the parsed WebApp metadata). */
  headers?:
    | Record<string, string>
    | ((parsed: ParsedWebAppUrl) => Record<string, string>);
  /** Default request timeout in milliseconds. */
  timeoutMs?: number;
}

export interface WebAppFetchInit extends RequestInit {
  timeoutMs?: number;
}

export interface WebAppClient {
  readonly parsed: ParsedWebAppUrl;
  readonly url: string;
  readonly baseUrl: string;
  readonly initData: string;
  readonly user?: WebAppUser;
  readonly queryId?: string;
  fetch(pathOrUrl: string, init?: WebAppFetchInit): Promise<Response>;
  json<T = unknown>(pathOrUrl: string, init?: WebAppFetchInit): Promise<T>;
}

export interface WebViewKeepAliveOptions {
  /** Interval in milliseconds between `prolongWebView` calls (defaults to 45000). */
  intervalMs?: number;
  /** Explicit bot username when calling in a non-DM chat. */
  bot?: string;
  silent?: boolean;
}

export interface WebAppBrowserlessOptions
  extends Omit<BrowserlessOptions, "tg"> {
  /** Optional `tg` chat handle for MiniApp resolution and `prolongWebView` keep-alive. */
  tg?: Pick<TelegramChat, "resolveMiniApp" | "prolongWebView">;
  /** Variable name to bind the WebApp URL to (defaults to `"url"`). */
  urlVariable?: string;
  /** Keep-alive configuration when `queryId` and `tg` are present; set `false` to disable. */
  keepAlive?: boolean | WebViewKeepAliveOptions;
}

/**
 * Tiny browser init script for dynamic pages that call `Telegram.WebApp.sendData(...)`
 * or `TelegramWebviewProxy.postEvent(...)` inside a headless browser.
 * Captured events are stored in `window.__telWebViewEvents`.
 */
export const WEBVIEW_BRIDGE_INIT_SCRIPT = `(() => {
  const events = (window.__telWebViewEvents = window.__telWebViewEvents || []);
  const postEvent = (eventType, eventData) => {
    events.push({ eventType, eventData, timestamp: Date.now() });
  };
  window.TelegramWebviewProxy = window.TelegramWebviewProxy || { postEvent };
})();`;

export function extractWebViewSource(source: WebViewSource): {
  url: string;
  queryId?: string;
} {
  if (typeof source === "string") {
    return { url: source };
  }
  if ("url" in source) {
    return { url: source.url, queryId: source.queryId };
  }
  if (source.kind !== "webview" && source.kind !== "url") {
    throw new Error(
      `expected a WebView or URL result, got click kind \`${source.kind}\``,
    );
  }
  return { url: source.value, queryId: source.queryId };
}

/**
 * Parses a Telegram-signed WebView launch URL (`#tgWebAppData=...`) so tasks can
 * directly authenticate against the WebApp backend without launching a browser.
 */
export function parseWebAppUrl(source: WebViewSource): ParsedWebAppUrl {
  const { url, queryId: explicitQueryId } = extractWebViewSource(source);
  const parsedUrl = new URL(url);

  const hashRaw = parsedUrl.hash.startsWith("#")
    ? parsedUrl.hash.slice(1)
    : parsedUrl.hash;
  const hashParams = new URLSearchParams(hashRaw);

  const initData =
    hashParams.get("tgWebAppData") ??
    parsedUrl.searchParams.get("tgWebAppData") ??
    "";
  if (!initData) {
    throw new Error(
      `URL does not contain \`tgWebAppData\` (initData): ${parsedUrl.origin}${parsedUrl.pathname}`,
    );
  }

  const params: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(initData)) {
    params[key] = value;
  }

  let user: WebAppUser | undefined;
  if (params.user) {
    try {
      user = JSON.parse(params.user) as WebAppUser;
    } catch {
      // Leave `user` undefined if non-JSON
    }
  }

  let themeParams: Record<string, unknown> | undefined;
  const rawTheme = hashParams.get("tgWebAppThemeParams");
  if (rawTheme) {
    try {
      themeParams = JSON.parse(rawTheme) as Record<string, unknown>;
    } catch {
      // Ignore malformed theme params
    }
  }

  const baseUrlObj = new URL(parsedUrl.toString());
  baseUrlObj.hash = "";

  return {
    url,
    baseUrl: baseUrlObj.toString(),
    origin: parsedUrl.origin,
    initData,
    params,
    queryId: explicitQueryId ?? params.query_id,
    user,
    version: hashParams.get("tgWebAppVersion") ?? undefined,
    platform: hashParams.get("tgWebAppPlatform") ?? undefined,
    themeParams,
  };
}

/**
 * Mode 1 (Direct API): Creates a lightweight HTTP client bound to the WebApp's
 * origin and signed `tgWebAppData` (`initData`), avoiding headless browser overhead.
 */
export function createWebAppClient(
  source: WebViewSource,
  options: WebAppClientOptions = {},
): WebAppClient {
  const parsed = parseWebAppUrl(source);
  const baseUrl = options.baseUrl ?? parsed.origin;
  const authHeader = options.authHeader ?? "Authorization";
  const authScheme = options.authScheme ?? "tma";
  const defaultTimeoutMs = options.timeoutMs;

  const extraHeaders =
    typeof options.headers === "function"
      ? options.headers(parsed)
      : (options.headers ?? {});

  const buildHeaders = (initHeaders?: HeadersInit): Headers => {
    const headers = new Headers();
    if (authHeader) {
      const authValue = authScheme
        ? `${authScheme} ${parsed.initData}`
        : parsed.initData;
      headers.set(authHeader, authValue);
    }
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
    if (initHeaders) {
      for (const [k, v] of new Headers(initHeaders)) {
        headers.set(k, v);
      }
    }
    return headers;
  };

  const webAppFetch = async (
    pathOrUrl: string,
    init: WebAppFetchInit = {},
  ): Promise<Response> => {
    const targetUrl = new URL(pathOrUrl, baseUrl).toString();
    const { timeoutMs, headers: initHeaders, signal, ...rest } = init;
    const effectiveTimeout = timeoutMs ?? defaultTimeoutMs;
    const effectiveSignal =
      signal ??
      (effectiveTimeout !== undefined
        ? AbortSignal.timeout(effectiveTimeout)
        : undefined);

    return await fetch(targetUrl, {
      ...rest,
      headers: buildHeaders(initHeaders),
      signal: effectiveSignal,
    });
  };

  const webAppJson = async <T = unknown>(
    pathOrUrl: string,
    init: WebAppFetchInit = {},
  ): Promise<T> => {
    const headers = new Headers(init.headers);
    if (init.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const response = await webAppFetch(pathOrUrl, { ...init, headers });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(
        `WebApp API ${pathOrUrl} returned HTTP ${response.status}: ${text}`,
      );
    }
    return JSON.parse(text) as T;
  };

  return {
    parsed,
    url: parsed.url,
    baseUrl,
    initData: parsed.initData,
    user: parsed.user,
    queryId: parsed.queryId,
    fetch: webAppFetch,
    json: webAppJson,
  };
}

/**
 * Periodically invokes `tg.prolongWebView(queryId)` while `fn` executes so
 * long-running browser WebView sessions (>60s) stay valid with Telegram.
 */
export async function withWebViewKeepAlive<T>(
  tg: Pick<TelegramChat, "prolongWebView">,
  queryId: string | undefined,
  fn: () => Promise<T>,
  options: WebViewKeepAliveOptions = {},
): Promise<T> {
  if (!queryId) {
    return await fn();
  }

  const intervalMs = options.intervalMs ?? 45_000;
  const timer = setInterval(() => {
    tg.prolongWebView(queryId, {
      bot: options.bot,
      silent: options.silent,
    }).catch((err) => {
      console.warn("prolongWebView failed:", err);
    });
  }, intervalMs);

  try {
    return await fn();
  } finally {
    clearInterval(timer);
  }
}

/**
 * Mode 2 (Dynamic Browser): Launches a WebView/MiniApp URL in Browserless BQL,
 * automatically injecting the signed URL variable (resolving `t.me/<bot>/<app>`
 * MiniApp links when `tg` is provided) and keeping `queryId` alive while running.
 */
export async function openWebAppInBrowserless<T = Record<string, unknown>>(
  source: WebViewSource,
  options: WebAppBrowserlessOptions,
): Promise<T> {
  const { url: rawUrl, queryId } = extractWebViewSource(source);
  const {
    tg,
    urlVariable = "url",
    keepAlive = true,
    variables,
    ...rest
  } = options;

  const resolvedUrl = tg ? await tg.resolveMiniApp(rawUrl) : rawUrl;
  const mergedVariables = {
    ...variables,
    [urlVariable]: resolvedUrl,
  };

  const runBql = () =>
    browserless<T>({
      ...rest,
      tg,
      variables: mergedVariables,
    });

  if (keepAlive !== false && tg && queryId) {
    const keepAliveOpts = typeof keepAlive === "object" ? keepAlive : {};
    return await withWebViewKeepAlive(tg, queryId, runBql, keepAliveOpts);
  }

  return await runBql();
}

export default {
  parseWebAppUrl,
  createWebAppClient,
  withWebViewKeepAlive,
  openWebAppInBrowserless,
  WEBVIEW_BRIDGE_INIT_SCRIPT,
};
