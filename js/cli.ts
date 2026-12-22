#!/usr/bin/env bun
import { parseArgs } from "node:util";
import {
  loadConfig,
  loginCommand,
  logoutCommand,
  runConfig,
} from "./runner.ts";

const HELP = `tel - A Telegram MTProto API CLI (Bun runtime + Rust napi-rs host)

Usage:
  tel login
  tel logout
  tel config --validate [tasks.ts]
  tel run [--config tasks.ts] [--user <id>] [--session-path <path>] [--task <name>]

Options:
  -h, --help      Show help
`;

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);

  if (!command || command === "-h" || command === "--help") {
    console.log(HELP);
    return;
  }

  switch (command) {
    case "login": {
      await loginCommand();
      return;
    }

    case "logout": {
      await logoutCommand();
      return;
    }

    case "config": {
      const { values, positionals } = parseArgs({
        args: rest,
        options: {
          validate: { type: "boolean", short: "v", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
        allowPositionals: true,
      });

      if (values.help) {
        console.log("Usage: tel config --validate [tasks.ts]");
        return;
      }

      if (!values.validate) {
        throw new Error(
          "no action specified; use --validate to validate the configuration file",
        );
      }

      const configPath = positionals[0] ?? "tasks.ts";
      const tasks = await loadConfig(configPath);
      console.info(
        `Configuration \`${configPath}\` is valid (${tasks.length} task(s)).`,
      );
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
          help: { type: "boolean", short: "h", default: false },
        },
        allowPositionals: false,
      });

      if (values.help) {
        console.log(
          "Usage: tel run [--config tasks.ts] [--user <id>] [--session-path <path>] [--task <name>]",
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
      });
      return;
    }

    default:
      throw new Error(`unknown command \`${command}\`. Run \`tel --help\` for usage.`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
