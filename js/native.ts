import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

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

export interface ClickResult {
  kind: "answer" | "url";
  value: string;
}

export interface InlineButtonInfo {
  index: number;
  text: string;
  kind: "callback" | "url" | "unsupported";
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
  click(key: string, timeoutMs?: number): Promise<ClickResult>;
  waitInlineKeyboard(options?: WaitKeyboardOptions): Promise<InlineKeyboardInfo>;
  clickButton(messageId: number, index: number): Promise<ClickResult>;
  resolveMiniApp(url: string): Promise<string>;
}

export interface NativeTelegramClient {
  isAuthorized(): Promise<boolean>;
  resolveChat(chatId?: string | null, chatName?: string | null): Promise<TelegramChat>;
  resolveMiniApp(url: string): Promise<string>;
  requestLoginCode(phone: string): Promise<NativeLoginToken>;
  signIn(token: NativeLoginToken, code: string): Promise<SignInOutcome>;
  checkPassword(password: string): Promise<LoggedInUser>;
  shutdown(): Promise<void>;
}

export interface NativeTelegramClientStatic {
  open(sessionPath: string): Promise<NativeTelegramClient>;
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

let cachedAddon: NativeAddon | undefined;

export function resolveNativeAddonPath(): string {
  if (process.env.TEL_NATIVE_PATH) {
    return resolve(process.env.TEL_NATIVE_PATH);
  }

  const root = resolve(import.meta.dir, "..");
  const libName =
    process.platform === "darwin"
      ? "libtel.dylib"
      : process.platform === "win32"
        ? "tel.dll"
        : "libtel.so";

  const candidates = [
    resolve(root, "native", "tel.node"),
    resolve(root, "target", "release", libName),
    resolve(root, "target", "debug", libName),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Could not locate tel native addon. Checked:\n${candidates.map((c) => `  - ${c}`).join("\n")}\nRun \`bun run build:native\` or set TEL_NATIVE_PATH.`,
  );
}

export function loadNativeAddon(): NativeAddon {
  if (!cachedAddon) {
    const addonPath = resolveNativeAddonPath();
    const require = createRequire(import.meta.url);
    cachedAddon = require(addonPath) as NativeAddon;
  }
  return cachedAddon;
}
