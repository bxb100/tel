#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { prepareOptions, runTemplate, runTemplateCli } from "bingo";
import { z } from "zod";

import template from "../src/template.ts";

const templateOptions = {
  name: { type: "string" },
  preset: { type: "string" },
  chatId: { type: "string" },
  "chat-id": { type: "string" },
  chatName: { type: "string" },
  "chat-name": { type: "string" },
  command: { type: "string" },
  buttonKey: { type: "string" },
  "button-key": { type: "string" },
  delay: { type: "string" },
  filename: { type: "string" },
  telSource: { type: "string" },
  "tel-source": { type: "string" },
} as const;

const runOptions = {
  mode: { type: "string" },
  offline: { type: "boolean" },
  "skip-requests": { type: "boolean" },
  "skip-files": { type: "boolean" },
  "skip-scripts": { type: "boolean" },
} as const;

const cliOptions = {
  ...templateOptions,
  ...runOptions,
  directory: { type: "string" },
} as const;

const EXISTING_FILES = [".tel-generator.json", ".env.example"];

interface ExistingDirectory {
  [name: string]: ExistingDirectory | [string] | undefined;
}

function addExistingFile(parent: ExistingDirectory, names: Array<string>, contents: string) {
  const [name, ...rest] = names;
  if (!name) return;
  if (rest.length === 0) {
    parent[name] = [contents];
    return;
  }
  const child = parent[name];
  const directory: ExistingDirectory = child === undefined || Array.isArray(child) ? {} : child;
  parent[name] = directory;
  addExistingFile(directory, rest, contents);
}

function readExistingFiles(directory: string) {
  const files: ExistingDirectory = {};
  for (const file of EXISTING_FILES) {
    const filePath = path.join(directory, file);
    if (fs.statSync(filePath, { throwIfNoEntry: false })?.isFile()) {
      addExistingFile(files, file.split("/"), fs.readFileSync(filePath, "utf8"));
    }
  }
  return files;
}

const KEBAB_TO_CAMEL_FLAGS: Record<string, string> = {
  "--chat-id": "--chatId",
  "--chat-name": "--chatName",
  "--button-key": "--buttonKey",
  "--tel-source": "--telSource",
};

/**
 * Rewrites kebab-case template flags in `process.argv` to camelCase so both
 * interactive `runTemplateCli` and non-interactive paths accept either form.
 */
function normalizeProcessArgv(): void {
  for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i]!;
    if (arg in KEBAB_TO_CAMEL_FLAGS) {
      process.argv[i] = KEBAB_TO_CAMEL_FLAGS[arg]!;
      continue;
    }
    const eqIdx = arg.indexOf("=");
    if (eqIdx > 0) {
      const flag = arg.slice(0, eqIdx);
      if (flag in KEBAB_TO_CAMEL_FLAGS) {
        process.argv[i] = `${KEBAB_TO_CAMEL_FLAGS[flag]!}${arg.slice(eqIdx)}`;
      }
    }
  }

  // Support positional target directory (e.g. `bun create @tgsign my-tasks`).
  const firstArg = process.argv[2];
  const hasDirectoryFlag = process.argv.slice(2).some((arg) => arg === "--directory" || arg.startsWith("--directory="));
  if (firstArg && !firstArg.startsWith("-") && !hasDirectoryFlag) {
    process.argv.splice(2, 1, "--directory", firstArg);
  }
}

function normalizeTemplateArgs(values: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = { ...values };
  if (normalized.chatId === undefined && normalized["chat-id"] !== undefined) {
    normalized.chatId = normalized["chat-id"];
  }
  if (normalized.chatName === undefined && normalized["chat-name"] !== undefined) {
    normalized.chatName = normalized["chat-name"];
  }
  if (normalized.buttonKey === undefined && normalized["button-key"] !== undefined) {
    normalized.buttonKey = normalized["button-key"];
  }
  if (normalized.telSource === undefined && normalized["tel-source"] !== undefined) {
    normalized.telSource = normalized["tel-source"];
  }
  delete normalized["chat-id"];
  delete normalized["chat-name"];
  delete normalized["button-key"];
  delete normalized["tel-source"];
  return normalized;
}

/** The `--mode` argument, or undefined when it is not passed. */
function readMode(): "setup" | "transition" | undefined {
  const { values } = parseArgs({
    options: { mode: runOptions.mode },
    strict: false,
    allowPositionals: true,
  });
  if (values.mode === undefined || values.mode === "setup" || values.mode === "transition") {
    return values.mode;
  }
  throw new Error(`Invalid --mode "${String(values.mode)}". Use setup or transition.`);
}

function parseTemplateOptions(values: Record<string, unknown>) {
  const normalized = normalizeTemplateArgs(values);
  const result = z.object(template.options).safeParse(normalized);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((issue) => `--${issue.path.join(".")}`))];
    throw new Error(`Missing or invalid template options: ${names.join(", ")}. Pass them after -- in vp create.`);
  }
  return result.data;
}

async function transition() {
  const { values } = parseArgs({ options: cliOptions });
  const {
    directory = ".",
    offline,
    "skip-requests": skipRequests,
    "skip-files": skipFiles,
    "skip-scripts": skipScripts,
    ...provided
  } = values;
  if (!fs.existsSync(directory)) {
    throw new Error(`Directory does not exist: ${directory}. Transition mode updates an existing project.`);
  }
  const files = readExistingFiles(directory);
  const prepared = await prepareOptions(template, {
    directory,
    existing: normalizeTemplateArgs(provided),
    files,
    offline,
  });
  await runTemplate(template, {
    directory,
    files,
    mode: "transition",
    options: parseTemplateOptions(prepared as Record<string, unknown>),
    refinements: { targetDirectory: path.resolve(directory) },
    offline,
    skips: { requests: skipRequests, files: skipFiles, scripts: skipScripts },
  });
  return 0;
}

async function main() {
  normalizeProcessArgv();
  const isHelp = process.argv.includes("--help") || process.argv.includes("--version");
  const mode = readMode();
  if (mode === "transition" && !isHelp) {
    return await transition();
  }
  if (process.env.VP_CREATE_INTERACTIVE !== "0" || isHelp) {
    if (mode === undefined) {
      process.argv.push("--mode", "setup");
    }
    return await runTemplateCli(template);
  }

  const { values } = parseArgs({ options: cliOptions });
  if (!values.directory?.trim()) {
    throw new Error("Missing --directory. Pass generator options after -- in vp create.");
  }
  const options = parseTemplateOptions(values as Record<string, unknown>);
  if (fs.existsSync(values.directory)) {
    throw new Error(
      `Directory already exists: ${values.directory}. To update an existing project, run vp create with --transition.`,
    );
  }

  await runTemplate(template, {
    directory: values.directory,
    mode: "setup",
    options,
    refinements: { targetDirectory: path.resolve(values.directory) },
    offline: values.offline,
    skips: {
      requests: values["skip-requests"],
      files: values["skip-files"],
      scripts: values["skip-scripts"],
    },
  });
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
