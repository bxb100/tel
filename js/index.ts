import type { HostContext } from "./host.ts";
import type { TelegramChat } from "./native.ts";

export type { HostContext } from "./host.ts";
export { createHost, env, log, randomDelay, sleep } from "./host.ts";
export type {
  ClickResult,
  InlineButtonInfo,
  InlineKeyboardInfo,
  LoggedInUser,
  NativeTelegramClient,
  SentDice,
  SentMessage,
  SessionRecord,
  TelegramChat,
  WaitKeyboardOptions,
} from "./native.ts";
export {
  appendToken,
  browserless,
  type BrowserlessOptions,
} from "./plugins/browserless.ts";
export {
  jevClick,
  resolveJsonPath,
  type JevClickOptions,
  type JevClickResult,
} from "./plugins/jev.ts";
export {
  llmAction,
  type LlmActionOptions,
  type LlmActionResult,
} from "./plugins/llm.ts";

export interface TelTask {
  name: string;
  chat_id?: string | number;
  chatId?: string | number;
  chat_name?: string;
  chatName?: string;
  cron?: string;
  delay?: number;
  run(tg: TelegramChat, host: HostContext): Promise<void> | void;
}

/**
 * Type helper for writing `tasks.ts` with full IDE autocomplete.
 */
export function defineTasks(tasks: TelTask[]): TelTask[] {
  return tasks;
}
