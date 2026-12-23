import type { TelegramChat } from "./native.ts";
import { createBrowserless, type BrowserlessConfig, type BrowserlessFn } from "./plugins/browserless.ts";
import { createJev, type BoundJevFn, type JevConfig, type JevFn } from "./plugins/jev.ts";
import { createLlm, type BoundLlmFn, type LlmConfig, type LlmFn } from "./plugins/llm.ts";

export interface BaseHostContext {
  sleep: (ms: number) => Promise<void>;
  randomDelay: (maxSeconds: number) => Promise<number>;
  fetch: typeof fetch;
  log: Console;
}

export interface HostPluginConfig {
  browserless?: BrowserlessConfig;
  jev?: JevConfig;
  llm?: LlmConfig;
}

export interface HostPluginMap {
  browserless: {
    unbound: BrowserlessFn;
    bound: BrowserlessFn;
  };
  jev: {
    unbound: JevFn;
    bound: BoundJevFn;
  };
  llm: {
    unbound: LlmFn;
    bound: BoundLlmFn;
  };
}

export type UnboundPluginsFor<TConfig extends HostPluginConfig> = {
  [
    K in keyof HostPluginMap & keyof TConfig as NonNullable<TConfig[K]> extends never ? never : K
  ]: undefined extends TConfig[K] ? HostPluginMap[K]["unbound"] | undefined : HostPluginMap[K]["unbound"];
};

export type BoundPluginsFor<TConfig extends HostPluginConfig> = {
  [
    K in keyof HostPluginMap & keyof TConfig as NonNullable<TConfig[K]> extends never ? never : K
  ]: undefined extends TConfig[K] ? HostPluginMap[K]["bound"] | undefined : HostPluginMap[K]["bound"];
};

export type UnboundHostContext<TConfig extends HostPluginConfig = Record<never, never>> = BaseHostContext &
  UnboundPluginsFor<TConfig>;

export type HostContext<TConfig extends HostPluginConfig = Record<never, never>> = BaseHostContext &
  BoundPluginsFor<TConfig>;

export type StrictShape<T, Allowed> = T & {
  [K in Exclude<keyof T, keyof Allowed>]: never;
};

export async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await Bun.sleep(ms);
}

export async function randomDelay(maxSeconds: number): Promise<number> {
  if (!Number.isFinite(maxSeconds) || maxSeconds <= 0) {
    return 0;
  }
  const upper = Math.floor(maxSeconds);
  const seconds = Math.floor(Math.random() * upper) + 1;
  await Bun.sleep(seconds * 1000);
  return seconds;
}

/**
 * Builds an unbound host context containing only the plugins explicitly configured in `config`.
 */
export function createHost(): BaseHostContext;
export function createHost<const TConfig extends HostPluginConfig>(
  config: StrictShape<TConfig, HostPluginConfig>,
): UnboundHostContext<TConfig>;
export function createHost(config?: HostPluginConfig): BaseHostContext &
  Partial<{
    browserless: BrowserlessFn;
    jev: JevFn;
    llm: LlmFn;
  }> {
  const base: BaseHostContext & Record<string, unknown> = {
    sleep,
    randomDelay,
    fetch,
    log: console,
  };

  if (!config) {
    return base;
  }

  let jevInstance: JevFn | undefined;
  if (config.jev !== undefined) {
    jevInstance = createJev(config.jev);
    base.jev = jevInstance;
  }

  if (config.browserless !== undefined) {
    base.browserless = createBrowserless(config.browserless);
  }

  if (config.llm !== undefined) {
    base.llm = createLlm({
      ...config.llm,
      jev: config.llm.jev ?? jevInstance,
    });
  }

  return base;
}

/**
 * Binds configured host plugins to a concrete `TelegramChat` handle for a task run.
 */
export function bindHost<TConfig extends HostPluginConfig>(
  host: UnboundHostContext<TConfig>,
  tg: TelegramChat,
): HostContext<TConfig> {
  const raw = host as BaseHostContext & {
    browserless?: BrowserlessFn;
    jev?: JevFn;
    llm?: LlmFn;
  };
  const bound: BaseHostContext & Record<string, unknown> = {
    sleep: raw.sleep,
    randomDelay: raw.randomDelay,
    fetch: raw.fetch,
    log: raw.log,
  };

  if (raw.browserless !== undefined) {
    bound.browserless = raw.browserless.bind(tg);
  }
  if (raw.jev !== undefined) {
    bound.jev = raw.jev.bind(tg);
  }
  if (raw.llm !== undefined) {
    bound.llm = raw.llm.bind(tg);
  }

  return bound as HostContext<TConfig>;
}

export const log = console;
export default { createHost, bindHost, sleep, randomDelay, fetch, log };
