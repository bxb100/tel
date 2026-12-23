import { existsSync, rmSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  bindHost,
  createHost,
  sleep,
  type BaseHostContext,
  type HostContext,
  type HostPluginConfig,
  type StrictShape,
  type UnboundHostContext,
  type UnboundPluginsFor,
} from "./host.ts";
import {
  loadNativeAddon,
  type NativeBindingOptions,
  type SessionRecord,
  type TelegramChat,
  type TelegramClientConfig,
} from "./native.ts";

export interface TelTask<THost = BaseHostContext> {
  name: string;
  chat_id?: string | number;
  chatId?: string | number;
  chat_name?: string;
  chatName?: string;
  delay?: number;
  run(tg: TelegramChat, host: THost): Promise<void> | void;
}

export interface ValidatedTask<THost = BaseHostContext> {
  name: string;
  chatId?: string;
  chatName?: string;
  delay?: number;
  run: TelTask<THost>["run"];
}

export interface OperatorConfig extends HostPluginConfig, NativeBindingOptions {
  /** Path to the grammers SQLite session file (required). */
  session_path: string;
  /** Optional stored login user id. */
  user?: number;
  /** Run only one task by name. */
  taskFilter?: string;
  /** Explicit Telegram MTProto API credentials (`apiId`, `apiHash`). */
  telegram?: TelegramClientConfig;
  /** Override CLI argv parsed by `op.run(tasks)` (defaults to `process.argv.slice(2)`). */
  argv?: string[];
  /** Validate tasks without connecting to Telegram. */
  validateOnly?: boolean;
}

export interface OperatorRunOverrides {
  session_path?: string;
  user?: number;
  taskFilter?: string;
  telegram?: TelegramClientConfig;
  nativePath?: string;
  argv?: string[];
  validateOnly?: boolean;
}

export type ConfiguredOperator<TConfig extends OperatorConfig> = Operator<TConfig> & UnboundPluginsFor<TConfig>;

export interface LoginOptions extends NativeBindingOptions {
  telegram?: TelegramClientConfig;
}

export interface LogoutOptions extends NativeBindingOptions {}

export interface CapturedConfigPayload {
  tasks: ValidatedTask<never>[];
  config?: OperatorConfig;
}

export interface CaptureContext {
  active: boolean;
  captured?: CapturedConfigPayload;
}

export const CAPTURE_CONTEXT_KEY = "__telCaptureContext";

function getCaptureContext(): CaptureContext | undefined {
  const ctx = (globalThis as Record<string, unknown>)[CAPTURE_CONTEXT_KEY];
  if (ctx && typeof ctx === "object" && "active" in ctx) {
    return ctx as CaptureContext;
  }
  return undefined;
}

function extractPluginConfig(options?: HostPluginConfig): HostPluginConfig {
  const config: HostPluginConfig = {};
  if (options?.browserless !== undefined) config.browserless = options.browserless;
  if (options?.jev !== undefined) config.jev = options.jev;
  if (options?.llm !== undefined) config.llm = options.llm;
  return config;
}

function mergeTelegramConfig(
  base?: TelegramClientConfig,
  override?: TelegramClientConfig,
): TelegramClientConfig | undefined {
  if (!base && !override) return undefined;
  return {
    apiId: override?.apiId ?? base?.apiId,
    apiHash: override?.apiHash ?? base?.apiHash,
  };
}

/**
 * Type helper for defining `tel` tasks with full IDE autocomplete.
 */
export function defineTasks<THost = BaseHostContext>(tasks: TelTask<THost>[]): TelTask<THost>[] {
  return tasks;
}

export function validateTasks<THost = BaseHostContext>(
  exported: unknown,
  sourceName = "tasks.ts",
): ValidatedTask<THost>[] {
  if (exported == null) {
    throw new Error(`config \`${sourceName}\` must provide a task object or array of tasks`);
  }

  const rawList = Array.isArray(exported) ? exported : typeof exported === "object" ? [exported] : null;

  if (!rawList) {
    throw new Error(`config \`${sourceName}\` must provide a task object or an array of tasks`);
  }

  if (rawList.length === 0) {
    throw new Error(`config \`${sourceName}\` defines no tasks`);
  }

  const seenNames = new Set<string>();
  const tasks: ValidatedTask<THost>[] = [];

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (!item || typeof item !== "object") {
      throw new Error(`task #${i} must be an object`);
    }
    const obj = item as Record<string, unknown>;

    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    if (!name) {
      throw new Error(`task #${i} must define a non-empty string \`name\``);
    }
    if (seenNames.has(name)) {
      throw new Error(`duplicate task name \`${name}\``);
    }
    seenNames.add(name);

    const chatId = parseOptionalId(obj.chat_id ?? obj.chatId, "chat_id");
    const chatName = parseOptionalString(obj.chat_name ?? obj.chatName, "chat_name");

    if (!chatId && !chatName) {
      throw new Error(`task \`${name}\` must specify \`chat_id\` or \`chat_name\``);
    }

    let delay: number | undefined;
    if (obj.delay !== undefined && obj.delay !== null) {
      if (typeof obj.delay !== "number" || !Number.isInteger(obj.delay) || obj.delay < 0) {
        throw new Error(`task \`${name}\`: \`delay\` must be a non-negative integer`);
      }
      delay = obj.delay;
    }

    if (typeof obj.run !== "function") {
      throw new Error(`task \`${name}\` must define a \`run(tg, host)\` function`);
    }

    tasks.push({
      name,
      chatId,
      chatName,
      delay,
      run: obj.run.bind(item) as TelTask<THost>["run"],
    });
  }

  return tasks;
}

function parseOptionalString(val: unknown, field: string): string | undefined {
  if (val === undefined || val === null) return undefined;
  if (typeof val !== "string") {
    throw new Error(`field \`${field}\` must be a string`);
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseOptionalId(val: unknown, field: string): string | undefined {
  if (val === undefined || val === null) return undefined;
  if (typeof val === "string") {
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof val === "number" && Number.isInteger(val)) {
    return String(val);
  }
  throw new Error(`field \`${field}\` must be a string or integer`);
}

export function selectTasks<THost = BaseHostContext>(
  tasks: ValidatedTask<THost>[],
  taskFilter?: string,
): ValidatedTask<THost>[] {
  if (!taskFilter) return tasks;
  const filtered = tasks.filter((t) => t.name === taskFilter);
  if (filtered.length === 0) {
    throw new Error(`task not found: ${taskFilter}`);
  }
  return filtered;
}

export function resolveSessionPath(user?: number, sessionPath?: string, nativeOptions?: NativeBindingOptions): string {
  const trimmed = sessionPath?.trim();
  if (trimmed) {
    if (!existsSync(trimmed)) {
      throw new Error("--session-path must point to an existing grammers SQLite session file");
    }
    return trimmed;
  }

  const native = loadNativeAddon(nativeOptions);
  if (user !== undefined) {
    const session = native.getSession(user);
    if (!session) {
      throw new Error(`no stored session for user ${user}`);
    }
    return verifyStoredSession(session);
  }

  const sessions = native.listSessions();
  if (sessions.length === 0) {
    throw new Error("no stored session; run `tel login` or pass --session-path");
  }
  if (sessions.length > 1) {
    throw new Error("multiple stored sessions; pass --user to select one");
  }
  return verifyStoredSession(sessions[0]!);
}

function verifyStoredSession(session: SessionRecord): string {
  if (!session.sessionPath.trim()) {
    throw new Error(`stored session for user ${session.userId} has no session path`);
  }
  if (!existsSync(session.sessionPath)) {
    throw new Error(`stored session file is missing for user ${session.userId}: ${session.sessionPath}`);
  }
  return session.sessionPath;
}

async function applyStartDelay<THost>(task: ValidatedTask<THost>): Promise<void> {
  if (!task.delay || task.delay <= 0) return;
  const seconds = Math.floor(Math.random() * task.delay) + 1;
  console.debug(`Waiting ${seconds}s before starting task \`${task.name}\``);
  await sleep(seconds * 1000);
}

/**
 * Explicit operator bound to a `session_path` and on-demand plugin configuration.
 * Only configured plugins are instantiated on `op`, `op.host`, and task `host`.
 */
export class Operator<TConfig extends OperatorConfig = OperatorConfig> {
  readonly config: Readonly<TConfig>;
  readonly host: UnboundHostContext<TConfig>;

  private constructor(config: TConfig) {
    if (!config || typeof config !== "object") {
      throw new Error("Operator.from(config) requires a config object");
    }
    if (typeof config.session_path !== "string") {
      throw new Error("Operator.from(config) requires a string `session_path`");
    }

    this.config = Object.freeze({ ...config });
    this.host = createHost(extractPluginConfig(config)) as UnboundHostContext<TConfig>;

    const hostRecord = this.host as unknown as Record<string, unknown>;
    for (const key of ["browserless", "jev", "llm"] as const) {
      if (hostRecord[key] !== undefined) {
        Object.defineProperty(this, key, {
          value: hostRecord[key],
          enumerable: true,
          configurable: false,
          writable: false,
        });
      }
    }
  }

  static from<const TConfig extends OperatorConfig>(
    config: StrictShape<TConfig, OperatorConfig>,
  ): ConfiguredOperator<TConfig> {
    return new Operator(config as TConfig) as unknown as ConfiguredOperator<TConfig>;
  }

  defineTasks(tasks: TelTask<HostContext<TConfig>>[]): TelTask<HostContext<TConfig>>[] {
    return tasks;
  }

  async runTasks(
    tasksInput: TelTask<HostContext<TConfig>> | TelTask<HostContext<TConfig>>[],
    overrides: OperatorRunOverrides = {},
  ): Promise<void> {
    const validated = validateTasks<HostContext<TConfig>>(tasksInput);
    const taskFilter = overrides.taskFilter ?? this.config.taskFilter;
    const tasks = selectTasks(validated, taskFilter);

    const effectiveUser = overrides.user ?? this.config.user;
    const effectiveSessionPath =
      overrides.session_path ?? (overrides.user !== undefined ? undefined : this.config.session_path);
    const nativeOptions: NativeBindingOptions = {
      nativePath: overrides.nativePath ?? this.config.nativePath,
    };
    const sessionPath = resolveSessionPath(effectiveUser, effectiveSessionPath, nativeOptions);

    const native = loadNativeAddon(nativeOptions);
    const telegramConfig = mergeTelegramConfig(this.config.telegram, overrides.telegram);
    const client = await native.NativeTelegramClient.open(sessionPath, telegramConfig);

    try {
      const authorized = await client.isAuthorized();
      if (!authorized) {
        throw new Error("Telegram session is not authorized");
      }

      for (const task of tasks) {
        try {
          const tg = await client.resolveChat(task.chatId ?? null, task.chatName ?? null);
          await applyStartDelay(task);
          const taskHost = bindHost(this.host, tg);
          await task.run(tg, taskHost);
          console.info("✔️ Done!");
        } catch (err) {
          console.error(`task ${task.name} failed:`, err instanceof Error ? err.message : err);
        }
      }
    } finally {
      await client.shutdown();
    }
  }

  async run(
    tasksInput: TelTask<HostContext<TConfig>> | TelTask<HostContext<TConfig>>[],
    overrides: OperatorRunOverrides = {},
  ): Promise<ValidatedTask<HostContext<TConfig>>[]> {
    const validated = validateTasks<HostContext<TConfig>>(tasksInput);

    const captureCtx = getCaptureContext();
    if (captureCtx?.active) {
      captureCtx.captured = {
        tasks: validated as ValidatedTask<never>[],
        config: this.config,
      };
      return validated;
    }

    const { values } = parseArgs({
      args: overrides.argv ?? this.config.argv ?? process.argv.slice(2),
      options: {
        validate: { type: "boolean", short: "v", default: false },
        user: { type: "string" },
        "session-path": { type: "string" },
        task: { type: "string" },
        "api-id": { type: "string" },
        "api-hash": { type: "string" },
        "native-path": { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: false,
      allowPositionals: true,
    });

    if (values.help) {
      const names = validated.map((t) => `  - ${t.name}`).join("\n");
      console.log(
        `Usage: bun tasks.ts [options]\n\nOptions:\n  --session-path <path>  Path to grammers SQLite session file\n  --user <id>            Stored login user id\n  --task <name>          Run only one task by name\n  --api-id <id>          Override Telegram API ID\n  --api-hash <hash>      Override Telegram API hash\n  --native-path <path>   Path to native binding loader\n  -v, --validate         Validate tasks without connecting to Telegram\n  -h, --help             Show help\n\nTasks:\n${names}`,
      );
      return validated;
    }

    const taskFilter =
      (typeof values.task === "string" ? values.task : undefined) ?? overrides.taskFilter ?? this.config.taskFilter;
    const selected = selectTasks(validated, taskFilter);

    if (overrides.validateOnly || this.config.validateOnly || values.validate) {
      console.info(`Configuration is valid (${selected.length} task(s)).`);
      return selected;
    }

    let cliUser: number | undefined;
    if (typeof values.user === "string") {
      cliUser = Number(values.user);
      if (!Number.isInteger(cliUser)) {
        throw new Error(`--user must be an integer, got: ${values.user}`);
      }
    }

    let cliApiId: number | undefined;
    if (typeof values["api-id"] === "string") {
      cliApiId = Number(values["api-id"]);
      if (!Number.isInteger(cliApiId) || cliApiId <= 0) {
        throw new Error(`--api-id must be a positive integer, got: ${values["api-id"]}`);
      }
    }

    const cliApiHash = typeof values["api-hash"] === "string" ? values["api-hash"] : undefined;
    const cliSessionPath = typeof values["session-path"] === "string" ? values["session-path"] : undefined;
    const cliNativePath = typeof values["native-path"] === "string" ? values["native-path"] : undefined;

    const mergedOverrides: OperatorRunOverrides = {
      ...overrides,
      taskFilter,
      nativePath: cliNativePath ?? overrides.nativePath,
      telegram: mergeTelegramConfig(
        overrides.telegram,
        cliApiId !== undefined || cliApiHash !== undefined ? { apiId: cliApiId, apiHash: cliApiHash } : undefined,
      ),
    };

    if (cliSessionPath !== undefined) {
      mergedOverrides.session_path = cliSessionPath;
    } else if (cliUser !== undefined) {
      mergedOverrides.user = cliUser;
      mergedOverrides.session_path = "";
    }

    await this.runTasks(validated as never, mergedOverrides);
    return selected;
  }
}

export async function login(options: LoginOptions = {}): Promise<void> {
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    const phone = (await rl.question("Phone number (e.g., +123456789): ")).trim();
    console.info("Connecting to Telegram...");

    const native = loadNativeAddon({ nativePath: options.nativePath });
    const sessionPath = native.sessionPathForPhone(phone);
    const client = await native.NativeTelegramClient.open(sessionPath, options.telegram);

    try {
      const token = await client.requestLoginCode(phone);
      const code = (await rl.question("Verification code: ")).trim();
      const outcome = await client.signIn(token, code);

      let user = outcome.user;
      if (outcome.status === "password_required") {
        const password = await rl.question("Two-step verification password: ");
        user = await client.checkPassword(password);
      }

      if (!user) {
        throw new Error("login succeeded without user metadata");
      }

      console.info(`Logged in as ${user.name}`);
      native.insertSession({
        userId: user.userId,
        name: user.name,
        sessionPath,
      });
      console.info("Session stored successfully.");
    } finally {
      await client.shutdown();
    }
  } finally {
    rl.close();
  }
}

export async function logout(options: LogoutOptions = {}): Promise<void> {
  const native = loadNativeAddon({ nativePath: options.nativePath });
  for (const session of native.listSessions()) {
    if (existsSync(session.sessionPath)) {
      rmSync(session.sessionPath);
    }
  }
  native.removeAllSessions();
  console.info("Logged out successfully. All session data removed.");
}
