import { describe, expect, test } from "bun:test";
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expandGithubSpecifier } from "../js/loader.ts";
import { loadNativeAddon, resolveNativeBindingPath } from "../js/native.ts";
import { resolveSessionPath } from "../js/run.ts";
import { loadConfig, loadConfigWithOptions, selectTasks, validateTasks } from "../js/runner.ts";

describe("native napi-rs addon", () => {
  test("loads the napi-rs binding and exposes Telegram host helpers", () => {
    const addon = loadNativeAddon();
    expect(addon.diceEmoticons()).toEqual(["🎲", "🏀", "🎯", "⚽", "🎳", "🎰"]);
    expect(typeof addon.NativeTelegramClient.open).toBe("function");
    expect(typeof addon.listSessions).toBe("function");
    expect(typeof addon.sessionPathForPhone).toBe("function");
  });

  test("resolveNativeBindingPath ignores TEL_NATIVE_PATH env and honors explicit nativePath", () => {
    const prev = process.env.TEL_NATIVE_PATH;
    process.env.TEL_NATIVE_PATH = "/nonexistent/from-env/index.js";
    try {
      expect(resolveNativeBindingPath()).toBe(resolve("index.js"));
      expect(resolveNativeBindingPath({ nativePath: "./custom/binding.js" })).toBe(resolve("./custom/binding.js"));
    } finally {
      if (prev === undefined) delete process.env.TEL_NATIVE_PATH;
      else process.env.TEL_NATIVE_PATH = prev;
    }
  });
});

describe("github specifier expansion", () => {
  test("expands default main branch and explicit ref", () => {
    expect(expandGithubSpecifier("github:bxb100/tel-plugins/jev.ts")).toBe(
      "https://raw.githubusercontent.com/bxb100/tel-plugins/main/jev.ts",
    );
    expect(expandGithubSpecifier("github:bxb100/tel-plugins/dir/bql.ts@v1.2.0")).toBe(
      "https://raw.githubusercontent.com/bxb100/tel-plugins/v1.2.0/dir/bql.ts",
    );
  });

  test("rejects incomplete specifiers", () => {
    expect(() => expandGithubSpecifier("github:bxb100/only-repo")).toThrow();
  });
});

describe("task validation and loader", () => {
  test("validates single object and array exports", () => {
    const list = validateTasks(
      [
        {
          name: "daily",
          chat_id: 123456,
          chat_name: "@bot",
          delay: 15,
          run() {},
        },
      ],
      "tasks.ts",
    );
    expect(list).toHaveLength(1);
    expect(list[0]!.chatId).toBe("123456");
    expect(list[0]!.delay).toBe(15);

    const single = validateTasks({ name: "solo", chatName: "@solo", run() {} }, "single.ts");
    expect(single).toHaveLength(1);
    expect(single[0]!.chatName).toBe("@solo");
  });

  test("rejects invalid task configs", () => {
    expect(() => validateTasks([{ name: "a", chat_id: "1" }], "bad.ts")).toThrow(/run\(tg, host\)/);

    expect(() =>
      validateTasks(
        [
          { name: "dup", chat_id: "1", run() {} },
          { name: "dup", chat_id: "2", run() {} },
        ],
        "dup.ts",
      ),
    ).toThrow(/duplicate task name/);

    expect(() => validateTasks([{ name: "c", run() {} }], "nochat.ts")).toThrow(/chat_id/);
  });

  test("filters tasks by name", () => {
    const tasks = validateTasks(
      [
        { name: "one", chat_id: "1", run() {} },
        { name: "two", chat_id: "2", run() {} },
      ],
      "t.ts",
    );
    expect(selectTasks(tasks, "two").map((t) => t.name)).toEqual(["two"]);
    expect(() => selectTasks(tasks, "missing")).toThrow(/task not found/);
  });

  test("resolveSessionPath ignores SESSION_PATH env", () => {
    const prev = process.env.SESSION_PATH;
    process.env.SESSION_PATH = "/nonexistent/env-session.sqlite";
    try {
      expect(() => resolveSessionPath(999999999)).toThrow(/no stored session for user 999999999/);
      expect(() => resolveSessionPath(undefined, "/nonexistent/explicit.sqlite")).toThrow(
        /--session-path must point to an existing/,
      );
    } finally {
      if (prev === undefined) delete process.env.SESSION_PATH;
      else process.env.SESSION_PATH = prev;
    }
  });

  test("loads all doc/examples/*.ts cleanly", async () => {
    const files = readdirSync("doc/examples")
      .filter((f) => f.endsWith(".ts"))
      .sort();
    expect(files).toEqual(["basic.ts", "browserless.ts", "jev.ts", "llm.ts", "webview-api.ts"]);

    for (const file of files) {
      const tasks = await loadConfig(`doc/examples/${file}`);
      expect(tasks.length).toBeGreaterThanOrEqual(1);
    }
  });

  test("loadConfigWithOptions captures tasks and OperatorConfig from Operator.from(config).run()", async () => {
    const opFile = join(tmpdir(), `tel-capture-op-${Date.now()}-${Math.random().toString(16).slice(2)}.ts`);

    writeFileSync(
      opFile,
      `
      import { Operator } from "${resolve("js/index.ts")}";
      const op = Operator.from({
        session_path: "custom.sqlite",
        browserless: { token: "tok-123" },
        telegram: { apiId: 42 },
      });
      await op.run([{ name: "bql_task", chat_id: "1", async run() {} }]);
      `,
    );

    try {
      const captured = await loadConfigWithOptions(opFile);
      expect(captured.tasks.map((t) => t.name)).toEqual(["bql_task"]);
      expect(captured.config?.session_path).toBe("custom.sqlite");
      expect(captured.config?.browserless?.token).toBe("tok-123");
      expect(captured.config?.telegram?.apiId).toBe(42);
    } finally {
      rmSync(opFile, { force: true });
    }
  });

  test("loads standalone tasks.ts outside repo importing tel/* and remote HTTP TS", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Response(`export function formatCode(code: string): string { return "CODE:" + code; }`, {
          headers: { "Content-Type": "application/typescript" },
        });
      },
    });

    const externalFile = join(tmpdir(), `tel-standalone-${Date.now()}-${Math.random().toString(16).slice(2)}.ts`);
    writeFileSync(
      externalFile,
      `
      import { defineTasks } from "tel";
      import { createBrowserless } from "tel/browserless";
      import { formatCode } from "http://127.0.0.1:${server.port}/plugin.ts";

      export default defineTasks([
        {
          name: "external_ts_task",
          chat_id: "999",
          async run(tg) {
            void createBrowserless;
            await tg.sendText(formatCode("42"));
          },
        },
      ]);
      `,
    );

    try {
      const tasks = await loadConfig(externalFile);
      expect(tasks).toHaveLength(1);
      const sent: string[] = [];
      await tasks[0]!.run(
        {
          async sendText(text: string) {
            sent.push(text);
            return { id: 1, text };
          },
        } as never,
        {} as never,
      );
      expect(sent).toEqual(["CODE:42"]);
    } finally {
      await server.stop(true);
      rmSync(externalFile, { force: true });
    }
  });

  test("resolves tgsign and tgsign/* imports identically to tel", async () => {
    const externalFile = join(tmpdir(), `tgsign-standalone-${Date.now()}-${Math.random().toString(16).slice(2)}.ts`);
    writeFileSync(
      externalFile,
      `
      import { defineTasks } from "tgsign";
      import { createBrowserless } from "tgsign/browserless";

      export default defineTasks([
        {
          name: "tgsign_alias_task",
          chat_id: "999",
          async run() {
            void createBrowserless;
          },
        },
      ]);
      `,
    );

    try {
      const tasks = await loadConfig(externalFile);
      expect(tasks).toHaveLength(1);
      expect(tasks[0]!.name).toBe("tgsign_alias_task");
    } finally {
      rmSync(externalFile, { force: true });
    }
  });

  test("CLI --help reports tgsign commands and explicit config flags", () => {
    const proc = Bun.spawnSync(["bun", "js/cli.ts", "--help"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    const out = proc.stdout.toString();
    expect(out).toContain("tgsign login");
    expect(out).toContain("tgsign run");
    expect(out).toContain("--api-id");
    expect(out).toContain("--github-token");
    expect(out).toContain("--native-path");
  });
});
