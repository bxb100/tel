import { existsSync, rmSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { createHost, sleep, type HostContext } from "./host.ts";
import { loadNativeAddon, type SessionRecord, type TelegramChat } from "./native.ts";

export interface TelTask {
  name: string;
  chat_id?: string | number;
  chatId?: string | number;
  chat_name?: string;
  chatName?: string;
  delay?: number;
  run(tg: TelegramChat, host: HostContext): Promise<void> | void;
}

export interface ValidatedTask {
  name: string;
  chatId?: string;
  chatName?: string;
  delay?: number;
  run: TelTask["run"];
}

export interface RunOptions {
  user?: number;
  sessionPath?: string;
  taskFilter?: string;
}

export interface CliRunOptions extends RunOptions {
  /** Override argv to parse (defaults to `process.argv.slice(2)`). */
  argv?: string[];
  /** Validate tasks without connecting to Telegram. */
  validateOnly?: boolean;
}

/**
 * Type helper for defining `tel` tasks with full IDE autocomplete.
 */
export function defineTasks(tasks: TelTask[]): TelTask[] {
  return tasks;
}

export function validateTasks(exported: unknown, sourceName = "tasks.ts"): ValidatedTask[] {
  if (exported == null) {
    throw new Error(`config \`${sourceName}\` must provide a task object or array of tasks`);
  }

  const rawList = Array.isArray(exported)
    ? exported
    : typeof exported === "object"
      ? [exported]
      : null;

  if (!rawList) {
    throw new Error(`config \`${sourceName}\` must provide a task object or an array of tasks`);
  }

  if (rawList.length === 0) {
    throw new Error(`config \`${sourceName}\` defines no tasks`);
  }

  const seenNames = new Set<string>();
  const tasks: ValidatedTask[] = [];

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
      run: obj.run.bind(item) as TelTask["run"],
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

export function selectTasks(tasks: ValidatedTask[], taskFilter?: string): ValidatedTask[] {
  if (!taskFilter) return tasks;
  const filtered = tasks.filter((t) => t.name === taskFilter);
  if (filtered.length === 0) {
    throw new Error(`task not found: ${taskFilter}`);
  }
  return filtered;
}

export function resolveSessionPath(user?: number, sessionPath?: string): string {
  const direct = Bun.env.SESSION_PATH || sessionPath;
  if (direct) {
    if (!existsSync(direct)) {
      throw new Error("--session-path must point to an existing grammers SQLite session file");
    }
    return direct;
  }

  const native = loadNativeAddon();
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
    throw new Error(
      `stored session file is missing for user ${session.userId}: ${session.sessionPath}`,
    );
  }
  return session.sessionPath;
}

async function applyStartDelay(task: ValidatedTask): Promise<void> {
  if (!task.delay || task.delay <= 0) return;
  const seconds = Math.floor(Math.random() * task.delay) + 1;
  console.debug(`Waiting ${seconds}s before starting task \`${task.name}\``);
  await sleep(seconds * 1000);
}

/**
 * Programmatically validates and executes a task (or list of tasks) against Telegram.
 */
export async function runTasks(
  tasksInput: TelTask | TelTask[],
  options: RunOptions = {},
): Promise<void> {
  const validated = validateTasks(tasksInput);
  const tasks = selectTasks(validated, options.taskFilter);
  const sessionPath = resolveSessionPath(options.user, options.sessionPath);

  const native = loadNativeAddon();
  const client = await native.NativeTelegramClient.open(sessionPath);
  const host = createHost();

  try {
    const authorized = await client.isAuthorized();
    if (!authorized) {
      throw new Error("Telegram session is not authorized");
    }

    for (const task of tasks) {
      try {
        const tg = await client.resolveChat(task.chatId ?? null, task.chatName ?? null);
        await applyStartDelay(task);
        await task.run(tg, host);
        console.info("✔️ Done!");
      } catch (err) {
        console.error(`task ${task.name} failed:`, err instanceof Error ? err.message : err);
      }
    }
  } finally {
    await client.shutdown();
  }
}

/**
 * Self-running entrypoint for standalone `tasks.ts` or bundled `tasks.js` scripts.
 *
 * Parses CLI flags (`--session-path`, `--user`, `--task`, `--validate`, `--help`),
 * validates tasks, and executes them directly without requiring an external runner CLI.
 */
const CAPTURE_KEY = "__telCapturedTasks";

export async function run(
  tasksInput: TelTask | TelTask[],
  options: CliRunOptions = {},
): Promise<ValidatedTask[]> {
  const validated = validateTasks(tasksInput);

  if (Bun.env.TEL_CAPTURE_TASKS === "1") {
    (globalThis as Record<string, unknown>)[CAPTURE_KEY] = validated;
    return validated;
  }

  const { values } = parseArgs({
    args: options.argv ?? process.argv.slice(2),
    options: {
      validate: { type: "boolean", short: "v", default: false },
      user: { type: "string" },
      "session-path": { type: "string" },
      task: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: false,
    allowPositionals: true,
  });

  if (values.help) {
    const names = validated.map((t) => `  - ${t.name}`).join("\n");
    console.log(
      `Usage: bun tasks.ts [options]\n\nOptions:\n  --session-path <path>  Path to grammers SQLite session file (or SESSION_PATH env)\n  --user <id>            Stored login user id\n  --task <name>          Run only one task by name\n  -v, --validate         Validate tasks without connecting to Telegram\n  -h, --help             Show help\n\nTasks:\n${names}`,
    );
    return validated;
  }

  const taskFilter =
    options.taskFilter ?? (typeof values.task === "string" ? values.task : undefined);
  const selected = selectTasks(validated, taskFilter);

  if (options.validateOnly || values.validate || Bun.env.TEL_VALIDATE_ONLY === "1") {
    console.info(`Configuration is valid (${selected.length} task(s)).`);
    return selected;
  }

  let user = options.user;
  if (user === undefined && typeof values.user === "string") {
    user = Number(values.user);
    if (!Number.isInteger(user)) {
      throw new Error(`--user must be an integer, got: ${values.user}`);
    }
  }

  const sessionPath =
    options.sessionPath ??
    (typeof values["session-path"] === "string" ? values["session-path"] : undefined);

  await runTasks(validated, { user, sessionPath, taskFilter });
  return selected;
}

export async function login(): Promise<void> {
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    const phone = (await rl.question("Phone number (e.g., +123456789): ")).trim();
    console.info("Connecting to Telegram...");

    const native = loadNativeAddon();
    const sessionPath = native.sessionPathForPhone(phone);
    const client = await native.NativeTelegramClient.open(sessionPath);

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

export async function logout(): Promise<void> {
  const native = loadNativeAddon();
  for (const session of native.listSessions()) {
    if (existsSync(session.sessionPath)) {
      rmSync(session.sessionPath);
    }
  }
  native.removeAllSessions();
  console.info("Logged out successfully. All session data removed.");
}
