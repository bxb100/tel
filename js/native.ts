import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface SessionRecord {
  userId: number;
  name: string;
  sessionPath: string;
}

export interface SentMessage {
  id: number;
  text: string;
}

export interface SentDice {
  id: number;
  emoticon: string;
}

export interface WebViewOptions {
  platform?: string;
  startParam?: string;
  themeParams?: string;
  compact?: boolean;
  fullscreen?: boolean;
  writeAllowed?: boolean;
  fromBotMenu?: boolean;
  silent?: boolean;
}

export interface RequestWebViewOptions extends Omit<WebViewOptions, "writeAllowed"> {
  bot?: string;
}

export interface ProlongWebViewOptions {
  bot?: string;
  silent?: boolean;
}

export interface WebViewBotOptions {
  bot?: string;
}

export interface WebViewResult {
  url: string;
  queryId?: string;
  fullsize: boolean;
  fullscreen: boolean;
  sameOrigin: boolean;
}

export interface ClickOptions {
  timeoutMs?: number;
  webView?: WebViewOptions;
}

export interface ClickButtonOptions {
  webView?: WebViewOptions;
}

export interface ClickResult {
  kind: "answer" | "url" | "webview";
  value: string;
  queryId?: string;
  fullsize?: boolean;
  fullscreen?: boolean;
}

export interface InlineButtonInfo {
  index: number;
  text: string;
  kind: "callback" | "url" | "webview" | "unsupported";
  url?: string;
}

export interface InlineKeyboardInfo {
  messageId: number;
  text: string;
  buttons: InlineButtonInfo[];
}

export interface WaitKeyboardOptions {
  timeoutMs?: number;
  key?: string;
}

export interface LoggedInUser {
  userId: number;
  name: string;
}

export interface NativeLoginToken {}

export interface SignInOutcome {
  status: "signed_in" | "password_required";
  user?: LoggedInUser;
}

export interface TelegramChat {
  sendText(text: string): Promise<SentMessage>;
  sendDice(emoticon?: string): Promise<SentDice>;
  click(key: string, options?: ClickOptions): Promise<ClickResult>;
  waitInlineKeyboard(options?: WaitKeyboardOptions): Promise<InlineKeyboardInfo>;
  clickButton(messageId: number, index: number, options?: ClickButtonOptions): Promise<ClickResult>;
  requestWebView(url?: string | null, options?: RequestWebViewOptions): Promise<WebViewResult>;
  openMiniApp(url: string, options?: WebViewOptions): Promise<WebViewResult>;
  resolveMiniApp(url: string, options?: WebViewOptions): Promise<string>;
  prolongWebView(queryId: string, options?: ProlongWebViewOptions): Promise<boolean>;
  sendWebViewData(buttonText: string, data: string, options?: WebViewBotOptions): Promise<void>;
  invokeWebViewCustomMethod(customMethod: string, paramsJson: string, options?: WebViewBotOptions): Promise<string>;
}

export interface NativeTelegramClient {
  isAuthorized(): Promise<boolean>;
  resolveChat(chatId?: string | null, chatName?: string | null): Promise<TelegramChat>;
  openMiniApp(url: string, options?: WebViewOptions): Promise<WebViewResult>;
  resolveMiniApp(url: string, options?: WebViewOptions): Promise<string>;
  requestLoginCode(phone: string): Promise<NativeLoginToken>;
  signIn(token: NativeLoginToken, code: string): Promise<SignInOutcome>;
  checkPassword(password: string): Promise<LoggedInUser>;
  shutdown(): Promise<void>;
}

export interface TelegramClientConfig {
  apiId?: number;
  apiHash?: string;
}

export interface NativeBindingOptions {
  nativePath?: string;
}

export interface NativeTelegramClientStatic {
  open(sessionPath: string, config?: TelegramClientConfig): Promise<NativeTelegramClient>;
}

export interface NativeAddon {
  NativeTelegramClient: NativeTelegramClientStatic;
  listSessions(): SessionRecord[];
  getSession(userId: number): SessionRecord | null;
  insertSession(record: SessionRecord): void;
  removeAllSessions(): void;
  sessionPathForPhone(phone: string): string;
  diceEmoticons(): string[];
}

const cachedAddons = new Map<string, NativeAddon>();

function isTelPackageRoot(dir: string): boolean {
  const pkgPath = resolve(dir, "package.json");
  if (!existsSync(pkgPath)) {
    return false;
  }
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      name?: unknown;
      napi?: { binaryName?: unknown };
    };
    return pkg.name === "tgsign" || pkg.name === "tel" || pkg.napi?.binaryName === "tel";
  } catch {
    return false;
  }
}

export function resolveNativeBindingPath(options?: NativeBindingOptions): string {
  const explicitPath = options?.nativePath?.trim();
  if (explicitPath) {
    return resolve(explicitPath);
  }

  // Unbundled source execution (`js/native.ts` inside the `tgsign` / `tel` package)
  const parentDir = resolve(import.meta.dir, "..");
  const adjacentBinding = resolve(parentDir, "index.js");
  if (existsSync(adjacentBinding) && isTelPackageRoot(parentDir)) {
    return adjacentBinding;
  }

  // Bundled execution (`dist/tasks.js` inside a user project): resolve via node_modules
  const cwdBase = pathToFileURL(resolve(process.cwd(), "__tgsign_resolve__.js")).href;
  const bases = [import.meta.url, cwdBase];
  const specifiers = ["tgsign/binding", "tel/binding"];

  for (const base of bases) {
    const req = createRequire(base);
    for (const specifier of specifiers) {
      try {
        return req.resolve(specifier);
      } catch {
        // Try next resolution base/specifier
      }
    }
  }

  throw new Error(
    "Could not locate tgsign native binding (`tgsign/binding` / `tel/binding`). Install `tgsign` (or `tel`) in node_modules or pass `nativePath` in options.",
  );
}

export function loadNativeAddon(options?: NativeBindingOptions): NativeAddon {
  const bindingPath = resolveNativeBindingPath(options);
  let addon = cachedAddons.get(bindingPath);
  if (!addon) {
    addon = createRequire(import.meta.url)(bindingPath) as NativeAddon;
    cachedAddons.set(bindingPath, addon);
  }
  return addon;
}
