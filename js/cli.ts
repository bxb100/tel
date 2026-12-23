#!/usr/bin/env bun
import { parseArgs } from "node:util";
import type { TelegramClientConfig } from "./native.ts";
import { loadConfig, loginCommand, logoutCommand, runConfig } from "./runner.ts";

const HELP = `tgsign - A Telegram MTProto API CLI (Bun runtime + Rust napi-rs host)

Usage:
  tgsign login [--api-id <id>] [--api-hash <hash>] [--native-path <path>]
  tgsign logout [--native-path <path>]
  tgsign config --validate [tasks.ts] [--github-token <token>]
  tgsign run [--config tasks.ts] [--user <id>] [--session-path <path>] [--task <name>] [--api-id <id>] [--api-hash <hash>] [--github-token <token>] [--native-path <path>]

Options:
  -h, --help      Show help
`;

function parseTelegramArgs(apiIdRaw: unknown, apiHashRaw: unknown): TelegramClientConfig | undefined {
  let apiId: number | undefined;
  if (typeof apiIdRaw === "string") {
    apiId = Number(apiIdRaw);
    if (!Number.isInteger(apiId) || apiId <= 0) {
      throw new Error(`--api-id must be a positive integer, got: ${apiIdRaw}`);
    }
  }
  const apiHash = typeof apiHashRaw === "string" ? apiHashRaw : undefined;
  if (apiId === undefined && apiHash === undefined) {
    return undefined;
  }
  return { apiId, apiHash };
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);

  if (!command || command === "-h" || command === "--help") {
    console.log(HELP);
    return;
  }

  switch (command) {
    case "login": {
      const { values } = parseArgs({
        args: rest,
        options: {
          "api-id": { type: "string" },
          "api-hash": { type: "string" },
          "native-path": { type: "string" },
          help: { type: "boolean", short: "h", default: false },
        },
        allowPositionals: false,
      });

      if (values.help) {
        console.log("Usage: tgsign login [--api-id <id>] [--api-hash <hash>] [--native-path <path>]");
        return;
      }

      await loginCommand({
        telegram: parseTelegramArgs(values["api-id"], values["api-hash"]),
        nativePath: values["native-path"],
      });
      return;
    }

    case "logout": {
      const { values } = parseArgs({
        args: rest,
        options: {
          "native-path": { type: "string" },
          help: { type: "boolean", short: "h", default: false },
        },
        allowPositionals: false,
      });

      if (values.help) {
        console.log("Usage: tgsign logout [--native-path <path>]");
        return;
      }

      await logoutCommand({
        nativePath: values["native-path"],
      });
      return;
    }

    case "config": {
      const { values, positionals } = parseArgs({
        args: rest,
        options: {
          validate: { type: "boolean", short: "v", default: false },
          "github-token": { type: "string" },
          help: { type: "boolean", short: "h", default: false },
        },
        allowPositionals: true,
      });

      if (values.help) {
        console.log("Usage: tgsign config --validate [tasks.ts] [--github-token <token>]");
        return;
      }

      if (!values.validate) {
        throw new Error("no action specified; use --validate to validate the configuration file");
      }

      const configPath = positionals[0] ?? "tasks.ts";
      const tasks = await loadConfig(configPath, {
        githubToken: values["github-token"],
      });
      console.info(`Configuration \`${configPath}\` is valid (${tasks.length} task(s)).`);
      return;
    }

    case "run": {
      const { values } = parseArgs({
        args: rest,
        options: {
          config: { type: "string", default: "tasks.ts" },
          user: { type: "string" },
          "session-path": { type: "string" },
          task: { type: "string" },
          "api-id": { type: "string" },
          "api-hash": { type: "string" },
          "github-token": { type: "string" },
          "native-path": { type: "string" },
          help: { type: "boolean", short: "h", default: false },
        },
        allowPositionals: false,
      });

      if (values.help) {
        console.log(
          "Usage: tgsign run [--config tasks.ts] [--user <id>] [--session-path <path>] [--task <name>] [--api-id <id>] [--api-hash <hash>] [--github-token <token>] [--native-path <path>]",
        );
        return;
      }

      let user: number | undefined;
      if (values.user !== undefined) {
        user = Number(values.user);
        if (!Number.isInteger(user)) {
          throw new Error(`--user must be an integer, got: ${values.user}`);
        }
      }

      await runConfig(values.config, {
        user,
        sessionPath: values["session-path"],
        taskFilter: values.task,
        telegram: parseTelegramArgs(values["api-id"], values["api-hash"]),
        githubToken: values["github-token"],
        nativePath: values["native-path"],
      });
      return;
    }

    default:
      throw new Error(`unknown command \`${command}\`. Run \`tgsign --help\` for usage.`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
