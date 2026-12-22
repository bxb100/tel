import { createTemplate } from "bingo";
import { z } from "zod";

import pkgJson from "../package.json" with { type: "json" };

export const PRESETS = ["basic", "browserless", "webview-api", "jev", "llm"] as const;
export type TelPreset = (typeof PRESETS)[number];

export interface TelConfigTemplateOptions {
  name: string;
  preset: TelPreset;
  chatId?: string;
  chatName?: string;
  command: string;
  buttonKey: string;
  cron?: string;
  delay?: number;
  filename: string;
}

const generatorMetaSchema = z.object({
  name: z.string().optional(),
  preset: z.enum(PRESETS).optional(),
  chatId: z.string().optional(),
  chatName: z.string().optional(),
  command: z.string().optional(),
  buttonKey: z.string().optional(),
  cron: z.string().optional(),
  delay: z.number().int().min(0).optional(),
  filename: z.string().optional(),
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
  if (options.cron?.trim()) {
    lines.push(`    cron: ${quote(options.cron.trim())},`);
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
      return `import { defineTasks } from "tel";

export default defineTasks([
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
      return `import { defineTasks } from "tel";
import { browserless } from "tel/browserless";
import { openWebAppInBrowserless } from "tel/webview";

export default defineTasks([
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
      return `import { defineTasks } from "tel";
import { createWebAppClient } from "tel/webview";

export default defineTasks([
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
      return `import { defineTasks } from "tel";
import { jevClick } from "tel/jev";

export default defineTasks([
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
      return `import { defineTasks } from "tel";
import { llmAction } from "tel/llm";

export default defineTasks([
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
  const lines = ["# Generated by tel-config generator", "SESSION_PATH="];

  switch (preset) {
    case "browserless":
      lines.push("BROWSERLESS_TOKEN=");
      break;
    case "jev":
      lines.push("JEV_API_KEY=");
      break;
    case "llm":
      lines.push(
        "OPENAI_API_KEY=",
        "OPENAI_MODEL=gpt-4o-mini",
        "# OPENAI_BASE_URL=https://api.openai.com/v1",
      );
      break;
    case "basic":
    case "webview-api":
      break;
  }

  return `${lines.join("\n")}\n`;
}

export default createTemplate({
  about: {
    name: pkgJson.name,
    description: pkgJson.description,
  },

  options: {
    name: z.string().min(1).describe("Task name (e.g. daily_checkin)"),
    preset: z
      .enum(PRESETS)
      .default("basic")
      .describe("Task preset: basic | browserless | webview-api | jev | llm"),
    chatId: z.string().optional().describe("Telegram chat_id (optional if chatName is set)"),
    chatName: z
      .string()
      .optional()
      .describe("Telegram @username or dialog title (defaults to @example_bot)"),
    command: z.string().default("/checkin").describe("Initial text/command to send"),
    buttonKey: z
      .string()
      .default("签到")
      .describe("Inline button prefix to click (used by basic, browserless, webview-api)"),
    cron: z.string().optional().describe("Optional 5-field or 6-field UTC cron expression"),
    delay: z.coerce
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Optional random startup delay in seconds (1..=delay)"),
    filename: z.string().default("tasks.ts").describe("Output task config filename"),
  },

  prepare({ files }) {
    const meta = readGeneratorMeta(files?.[".tel-generator.json"]);
    return {
      name: meta?.name,
      preset: meta?.preset,
      chatId: meta?.chatId,
      chatName: meta?.chatName,
      command: meta?.command,
      buttonKey: meta?.buttonKey,
      cron: meta?.cron,
      delay: meta?.delay,
      filename: meta?.filename,
    };
  },

  async produce({ options }) {
    const filename = options.filename.trim() || "tasks.ts";
    const meta = {
      name: options.name,
      preset: options.preset,
      ...(options.chatId ? { chatId: options.chatId } : {}),
      ...(options.chatName ? { chatName: options.chatName } : {}),
      command: options.command,
      buttonKey: options.buttonKey,
      ...(options.cron ? { cron: options.cron } : {}),
      ...(options.delay !== undefined ? { delay: options.delay } : {}),
      filename,
    };

    return {
      files: {
        ".env.example": renderEnvExample(options.preset),
        ".tel-generator.json": `${JSON.stringify(meta, null, 2)}\n`,
      },
      suggestions: [
        `Validate config: bun run js/cli.ts config --validate ${filename}`,
        `Run task:        bun run js/cli.ts run --config ${filename} --task ${options.name}`,
        `Upload to R2:    mise run push ${filename}`,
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
      },
    };
  },
});
