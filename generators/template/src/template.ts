import fs from "node:fs";
import path from "node:path";

import { createTemplate } from "bingo";
import { z } from "zod";

import rootPkgJson from "../../../package.json" with { type: "json" };
import pkgJson from "../package.json" with { type: "json" };

export const PRESETS = ["basic", "browserless", "webview-api", "jev", "llm"] as const;
export type TelPreset = (typeof PRESETS)[number];

export const DEFAULT_GITHUB_REPO = "bxb100/tel";
export const MAIN_NPM_PACKAGE = "tgsign";

function checkTelRepoDir(dir: string): boolean {
  return (
    fs.existsSync(path.join(dir, "Cargo.toml")) &&
    fs.existsSync(path.join(dir, "js", "index.ts")) &&
    fs.existsSync(path.join(dir, "generators", "template", "package.json"))
  );
}

function detectLocalTelRepoRoot(startDir = import.meta.dirname): string | undefined {
  // Works from both `generators/template/src/template.ts` (3 levels) and
  // bundled `generators/template/dist/index.mjs` (2 levels).
  for (const rel of ["../..", "../../.."]) {
    const candidate = path.resolve(startDir, rel);
    if (checkTelRepoDir(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export const LOCAL_TEL_REPO_ROOT = detectLocalTelRepoRoot();
export const TEL_REPO_ROOT = LOCAL_TEL_REPO_ROOT ?? path.resolve(import.meta.dirname, "../..");

const BUN_TYPES_VERSION = rootPkgJson.devDependencies?.["@types/bun"] ?? "^1.5.0";

export function isLocalTelRepo(repoRoot = LOCAL_TEL_REPO_ROOT): boolean {
  return repoRoot !== undefined && checkTelRepoDir(repoRoot);
}

export interface TelConfigTemplateOptions {
  name: string;
  preset: TelPreset;
  chatId?: string;
  chatName?: string;
  command: string;
  buttonKey: string;
  delay?: number;
  filename: string;
  telSource: string;
}

export interface TelConfigRefinements {
  targetDirectory?: string;
}

const generatorMetaSchema = z.object({
  name: z.string().optional(),
  preset: z.enum(PRESETS).optional(),
  chatId: z.string().optional(),
  chatName: z.string().optional(),
  command: z.string().optional(),
  buttonKey: z.string().optional(),
  delay: z.number().int().min(0).optional(),
  filename: z.string().optional(),
  telSource: z.string().optional(),
});

function readGeneratorMeta(file: unknown) {
  const contents: unknown = Array.isArray(file) ? file[0] : file;
  if (typeof contents !== "string") {
    return undefined;
  }
  try {
    const result = generatorMetaSchema.safeParse(JSON.parse(contents));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

function toPosixPath(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

function readDirectoryFromArgv(argv = process.argv.slice(2)): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--directory" && i + 1 < argv.length) {
      return argv[i + 1];
    }
    if (arg.startsWith("--directory=")) {
      return arg.slice("--directory=".length);
    }
  }
  return undefined;
}

/**
 * Normalizes a task name into a valid npm package name.
 */
export function toPackageName(taskName: string): string {
  const normalized = taskName
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "");
  return normalized || "tel-tasks";
}

/**
 * Resolves the `tel` dependency specifier for `package.json` from `--tel-source`.
 *
 * Supported values:
 * - `"local"` (default inside repo): `file:` reference to the local `tel` repository
 * - `"npm"` (default when published): `npm:tgsign@^<version>`
 * - `"github"`: `github:bxb100/tel`
 * - `"github:<owner>/<repo>[#ref]"`: passed through verbatim
 * - `"file:<path>"` or relative/absolute filesystem path: normalized to `file:<path>`
 * - Semver range / dist-tag (e.g. `"^0.1.0"`, `"latest"`): resolved to `npm:tgsign@<spec>`
 */
export function resolveTelDependency(telSource: string, targetDirectory?: string): string {
  const effectiveTarget = targetDirectory ?? readDirectoryFromArgv();
  const trimmed = telSource.trim();
  if (!trimmed || trimmed === "local") {
    if (!isLocalTelRepo()) {
      return `npm:${MAIN_NPM_PACKAGE}@^${pkgJson.version}`;
    }
    if (effectiveTarget) {
      const rel = path.relative(path.resolve(effectiveTarget), TEL_REPO_ROOT);
      if (!path.isAbsolute(rel)) {
        const posixRel = toPosixPath(rel || ".");
        const upHops = posixRel.split("/").filter((segment) => segment === "..").length;
        if (upHops <= 2) {
          return `file:${posixRel}`;
        }
      }
    }
    return `file:${toPosixPath(TEL_REPO_ROOT)}`;
  }

  if (trimmed === "npm") {
    return `npm:${MAIN_NPM_PACKAGE}@^${pkgJson.version}`;
  }

  if (trimmed === "github") {
    return `github:${DEFAULT_GITHUB_REPO}`;
  }

  if (
    trimmed.startsWith("github:") ||
    trimmed.startsWith("file:") ||
    trimmed.startsWith("workspace:") ||
    trimmed.startsWith("npm:") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://")
  ) {
    return trimmed;
  }

  if (trimmed.startsWith(".") || trimmed.startsWith("/") || trimmed.startsWith("~")) {
    return `file:${toPosixPath(trimmed)}`;
  }

  return `npm:${MAIN_NPM_PACKAGE}@${trimmed}`;
}

export function renderPackageJson(
  options: Pick<TelConfigTemplateOptions, "name" | "filename" | "telSource">,
  targetDirectory?: string,
): string {
  const filename = options.filename.trim() || "tasks.ts";
  const outJs = filename.replace(/\.tsx?$/, ".js");
  const manifest = {
    name: toPackageName(options.name),
    private: true,
    type: "module",
    scripts: {
      validate: `bun ${filename} --validate`,
      start: `bun ${filename}`,
      build: `bun build ${filename} --target=bun --outfile dist/${outJs}`,
    },
    dependencies: {
      tel: resolveTelDependency(options.telSource, targetDirectory),
    },
    devDependencies: {
      "@types/bun": BUN_TYPES_VERSION,
    },
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function renderTsConfig(): string {
  const tsconfig = {
    compilerOptions: {
      types: ["bun"],
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "bundler",
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
    },
    include: ["**/*.ts"],
    exclude: ["dist", "node_modules"],
  };
  return `${JSON.stringify(tsconfig, null, 2)}\n`;
}

export function renderGitIgnore(): string {
  return ".env\nnode_modules/\ndist/\n";
}

function quote(value: string): string {
  return JSON.stringify(value);
}

function renderTaskHeader(options: TelConfigTemplateOptions): string[] {
  const lines: string[] = [`    name: ${quote(options.name)},`];

  const chatId = options.chatId?.trim();
  const chatName = options.chatName?.trim();

  if (chatId) {
    lines.push(`    chat_id: ${quote(chatId)},`);
  }
  if (chatName || !chatId) {
    lines.push(`    chat_name: ${quote(chatName || "@example_bot")},`);
  }
  if (options.delay !== undefined) {
    lines.push(`    delay: ${options.delay},`);
  }

  return lines;
}

export function renderTaskConfig(options: TelConfigTemplateOptions): string {
  const header = renderTaskHeader(options).join("\n");
  const cmd = quote(options.command);
  const btnKey = quote(options.buttonKey);

  switch (options.preset) {
    case "basic":
      return `import { run } from "tel";

await run([
  {
${header}
    async run(tg, host) {
      await tg.sendText(${cmd});
      await host.sleep(1000);

      const res = await tg.click(${btnKey});
      console.info("Click result:", res);
    },
  },
]);
`;

    case "browserless":
      return `import { run } from "tel";
import { browserless } from "tel/browserless";
import { openWebAppInBrowserless } from "tel/webview";

await run([
  {
${header}
    async run(tg, host) {
      await tg.sendText(${cmd});

      const btn = await tg.click(${btnKey});
      const token = host.env("BROWSERLESS_TOKEN");

      const page = await openWebAppInBrowserless<{
        goto: { status: number };
        reconnect: { browserQLEndpoint: string };
      }>(btn, {
        tg,
        token,
        operationName: "Go",
        query: \`
          mutation Go($url: String!) {
            goto(url: $url, waitUntil: networkIdle) {
              status
            }
            reconnect(timeout: 30000) {
              browserQLEndpoint
            }
          }
        \`,
      });

      const scrape = await browserless<{ text: { text: string } }>({
        token,
        url: page.reconnect.browserQLEndpoint,
        operationName: "Scrape",
        query: \`
          mutation Scrape {
            text(selector: ".result") {
              text
            }
          }
        \`,
      });

      console.info("Scraped:", scrape.text.text, "HTTP status:", page.goto.status);
    },
  },
]);
`;

    case "webview-api":
      return `import { run } from "tel";
import { createWebAppClient } from "tel/webview";

await run([
  {
${header}
    async run(tg) {
      await tg.sendText(${cmd});

      const webview = await tg.click(${btnKey});
      const api = createWebAppClient(webview, {
        authHeader: "Authorization",
        authScheme: "tma",
      });

      console.info("WebApp user:", api.user?.username ?? api.user?.id);

      const result = await api.json<{ message?: string }>("/api/checkin", {
        method: "POST",
      });
      console.info("Check-in response:", result);
    },
  },
]);
`;

    case "jev":
      return `import { run } from "tel";
import { jevClick } from "tel/jev";

await run([
  {
${header}
    async run(tg) {
      await tg.sendText(${cmd});

      const res = await jevClick(tg, {
        instructions: "选择正确的按钮",
      });
      console.info(\`JEV clicked \\\`\${res.buttonText}\\\`:\`, res.value);
    },
  },
]);
`;

    case "llm":
      return `import { run } from "tel";
import { llmAction } from "tel/llm";

await run([
  {
${header}
    async run(tg) {
      await llmAction(tg, "Send a dice emoji to start the game");
    },
  },
]);
`;
  }
}

export function renderEnvExample(preset: TelPreset): string {
  const lines = ["# Generated by tgsign generator", "SESSION_PATH="];

  switch (preset) {
    case "browserless":
      lines.push("BROWSERLESS_TOKEN=");
      break;
    case "jev":
      lines.push("JEV_API_KEY=");
      break;
    case "llm":
      lines.push("OPENAI_API_KEY=", "OPENAI_MODEL=gpt-4o-mini", "# OPENAI_BASE_URL=https://api.openai.com/v1");
      break;
    case "basic":
    case "webview-api":
      break;
  }

  return `${lines.join("\n")}\n`;
}

const templateOptionSchemas = {
  name: z.string().min(1).describe("Task name (e.g. daily_checkin)"),
  preset: z.enum(PRESETS).default("basic").describe("Task preset: basic | browserless | webview-api | jev | llm"),
  chatId: z.string().optional().describe("Telegram chat_id (optional if chatName is set)"),
  chatName: z.string().optional().describe("Telegram @username or dialog title (defaults to @example_bot)"),
  command: z.string().default("/checkin").describe("Initial text/command to send"),
  buttonKey: z
    .string()
    .default("签到")
    .describe("Inline button prefix to click (used by basic, browserless, webview-api)"),
  delay: z.coerce.number().int().min(0).optional().describe("Optional random startup delay in seconds (1..=delay)"),
  filename: z.string().default("tasks.ts").describe("Output task config filename"),
  telSource: z
    .string()
    .default(isLocalTelRepo() ? "local" : "npm")
    .describe(
      'Dependency source for "tel": local | npm | github | github:<owner>/<repo>[#ref] | file:<path> | <semver>',
    ),
};

export default createTemplate<typeof templateOptionSchemas, TelConfigRefinements>({
  about: {
    name: pkgJson.name,
    description: pkgJson.description,
  },

  options: templateOptionSchemas,

  prepare({ files }) {
    const meta = readGeneratorMeta(files?.[".tel-generator.json"]);
    return {
      name: meta?.name,
      preset: meta?.preset,
      chatId: meta?.chatId,
      chatName: meta?.chatName,
      command: meta?.command,
      buttonKey: meta?.buttonKey,
      delay: meta?.delay,
      filename: meta?.filename,
      telSource: meta?.telSource,
    };
  },

  async produce({ options, refinements }) {
    const filename = options.filename.trim() || "tasks.ts";
    const outJs = filename.replace(/\.tsx?$/, ".js");
    const defaultTelSource = isLocalTelRepo() ? "local" : "npm";
    const telSource = options.telSource.trim() || defaultTelSource;
    const meta = {
      name: options.name,
      preset: options.preset,
      ...(options.chatId ? { chatId: options.chatId } : {}),
      ...(options.chatName ? { chatName: options.chatName } : {}),
      command: options.command,
      buttonKey: options.buttonKey,
      ...(options.delay !== undefined ? { delay: options.delay } : {}),
      filename,
      telSource,
    };

    return {
      files: {
        "package.json": renderPackageJson({ name: options.name, filename, telSource }, refinements?.targetDirectory),
        "tsconfig.json": renderTsConfig(),
        ".env.example": renderEnvExample(options.preset),
        ".tel-generator.json": `${JSON.stringify(meta, null, 2)}\n`,
      },
      suggestions: [
        "Install:  bun install",
        `Validate: bun ${filename} --validate`,
        `Run:      bun ${filename} --session-path <session.sqlite> --task ${options.name}`,
        `Bundle:   bun build ${filename} --target=bun --outfile dist/${outJs}`,
        `Upload:   mise run push dist/${outJs}`,
      ],
    };
  },

  async setup({ options }) {
    const filename = options.filename.trim() || "tasks.ts";
    return {
      files: {
        [filename]: renderTaskConfig({
          ...options,
          filename,
        }),
        ".gitignore": renderGitIgnore(),
      },
    };
  },
});
