import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { importConfigModule, type LoaderOptions } from "./loader.ts";
import {
  CAPTURE_CONTEXT_KEY,
  Operator,
  login as loginCommand,
  logout as logoutCommand,
  resolveSessionPath,
  selectTasks,
  validateTasks,
  type CaptureContext,
  type CapturedConfigPayload,
  type OperatorConfig,
  type OperatorRunOverrides,
  type ValidatedTask,
} from "./run.ts";

export {
  loginCommand,
  logoutCommand,
  resolveSessionPath,
  selectTasks,
  validateTasks,
  type LoaderOptions,
  type OperatorConfig,
  type OperatorRunOverrides,
  type ValidatedTask,
};

export interface RunConfigOptions extends OperatorRunOverrides, LoaderOptions {
  sessionPath?: string;
}

export async function loadConfigWithOptions(
  configPath: string,
  options?: LoaderOptions,
): Promise<CapturedConfigPayload> {
  const fullPath = resolve(configPath);
  if (!existsSync(fullPath)) {
    throw new Error(`config file not found: ${configPath}`);
  }

  const g = globalThis as Record<string, unknown>;
  const prevContext = g[CAPTURE_CONTEXT_KEY];
  const captureCtx: CaptureContext = { active: true };
  g[CAPTURE_CONTEXT_KEY] = captureCtx;

  try {
    const mod = await importConfigModule(fullPath, options);

    if (mod.default !== undefined) {
      return { tasks: validateTasks<never>(mod.default, configPath) };
    }
    if (captureCtx.captured !== undefined) {
      return {
        tasks: validateTasks<never>(captureCtx.captured.tasks, configPath),
        config: captureCtx.captured.config,
      };
    }
    return { tasks: validateTasks<never>(undefined, configPath) };
  } finally {
    if (prevContext === undefined) {
      delete g[CAPTURE_CONTEXT_KEY];
    } else {
      g[CAPTURE_CONTEXT_KEY] = prevContext;
    }
  }
}

export async function loadConfig(configPath: string, options?: LoaderOptions): Promise<ValidatedTask[]> {
  const payload = await loadConfigWithOptions(configPath, options);
  return payload.tasks as ValidatedTask[];
}

export async function runConfig(configPath: string, options: RunConfigOptions = {}): Promise<void> {
  const { tasks, config: capturedConfig } = await loadConfigWithOptions(configPath, {
    githubToken: options.githubToken,
  });

  const explicitSessionPath = options.session_path ?? options.sessionPath;
  const resolvedSessionPath =
    explicitSessionPath ?? (options.user !== undefined ? "" : (capturedConfig?.session_path ?? ""));

  const mergedConfig: OperatorConfig = {
    ...capturedConfig,
    session_path: resolvedSessionPath,
    user: options.user ?? capturedConfig?.user,
    taskFilter: options.taskFilter ?? capturedConfig?.taskFilter,
    nativePath: options.nativePath ?? capturedConfig?.nativePath,
    telegram:
      capturedConfig?.telegram || options.telegram
        ? {
            apiId: options.telegram?.apiId ?? capturedConfig?.telegram?.apiId,
            apiHash: options.telegram?.apiHash ?? capturedConfig?.telegram?.apiHash,
          }
        : undefined,
  };

  const op = Operator.from(mergedConfig);
  await op.runTasks(tasks as never);
}
