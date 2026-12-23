export interface HostContext {
  env(name: string, fallback?: string): string | undefined;
  sleep(ms: number): Promise<void>;
  randomDelay(maxSeconds: number): Promise<number>;
  fetch: typeof fetch;
  log: Console;
}

export function env(name: string, fallback?: string): string | undefined {
  return Bun.env[name] ?? fallback;
}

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

export function createHost(): HostContext {
  return {
    env,
    sleep,
    randomDelay,
    fetch,
    log: console,
  };
}

export const log = console;
export default { env, sleep, randomDelay, fetch, log };
