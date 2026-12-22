import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { importConfigModule } from "./loader.ts";
import {
  login as loginCommand,
  logout as logoutCommand,
  resolveSessionPath,
  runTasks,
  selectTasks,
  validateTasks,
  type RunOptions,
  type ValidatedTask,
} from "./run.ts";

export {
  loginCommand,
  logoutCommand,
  resolveSessionPath,
  selectTasks,
  validateTasks,
  type RunOptions,
  type ValidatedTask,
};

const CAPTURE_KEY = "__telCapturedTasks";

export async function loadConfig(configPath: string): Promise<ValidatedTask[]> {
  const fullPath = resolve(configPath);
  if (!existsSync(fullPath)) {
    throw new Error(`config file not found: ${configPath}`);
  }

  const prevCapture = Bun.env.TEL_CAPTURE_TASKS;
  const g = globalThis as Record<string, unknown>;
  delete g[CAPTURE_KEY];
  Bun.env.TEL_CAPTURE_TASKS = "1";

  try {
    const mod = await importConfigModule(fullPath);
    const captured = g[CAPTURE_KEY];
    delete g[CAPTURE_KEY];

    if (mod.default !== undefined) {
      return validateTasks(mod.default, configPath);
    }
    if (captured !== undefined) {
      return validateTasks(captured, configPath);
    }
    return validateTasks(undefined, configPath);
  } finally {
    delete g[CAPTURE_KEY];
    if (prevCapture === undefined) {
      delete Bun.env.TEL_CAPTURE_TASKS;
    } else {
      Bun.env.TEL_CAPTURE_TASKS = prevCapture;
    }
  }
}

export async function runConfig(configPath: string, options: RunOptions = {}): Promise<void> {
  const allTasks = await loadConfig(configPath);
  await runTasks(allTasks, options);
}
