import { describe, expect, test } from "bun:test";
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nextCronDate, validateCron } from "../js/cron.ts";
import { expandGithubSpecifier } from "../js/loader.ts";
import { loadNativeAddon } from "../js/native.ts";
import { loadConfig, selectTasks, validateTasks } from "../js/runner.ts";

describe("native napi-rs addon", () => {
  test("loads native/tel.node and exposes Telegram host helpers", () => {
    const addon = loadNativeAddon();
    expect(addon.diceEmoticons()).toEqual(["🎲", "🏀", "🎯", "⚽", "🎳", "🎰"]);
    expect(typeof addon.NativeTelegramClient.open).toBe("function");
    expect(typeof addon.listSessions).toBe("function");
    expect(typeof addon.sessionPathForPhone).toBe("function");
  });
});

describe("cron parser", () => {
  test("accepts 5-field and 6-field expressions", () => {
    expect(() => validateCron("0 9 * * 1-5")).not.toThrow();
    expect(() => validateCron("0 0 9 * * *")).not.toThrow();
    expect(() => validateCron("*/15 * * * * *")).not.toThrow();
  });

  test("rejects invalid cron expressions", () => {
    expect(() => validateCron("invalid_cron")).toThrow(/invalid cron/);
    expect(() => validateCron("60 * * * * *")).toThrow(/out of range/);
  });

  test("computes next UTC occurrence accurately", () => {
    const from = new Date("2026-06-15T08:59:50Z");
    const next = nextCronDate("0 0 9 * * *", from);
    expect(next.toISOString()).toBe("2026-06-15T09:00:00.000Z");

    const nextFiveField = nextCronDate("30 10 * * *", from);
    expect(nextFiveField.toISOString()).toBe("2026-06-15T10:30:00.000Z");
  });
});

describe("github specifier expansion", () => {
  test("expands default main branch and explicit ref", () => {
    expect(expandGithubSpecifier("github:bxb100/tel-plugins/jev.ts")).toBe(
      "https://raw.githubusercontent.com/bxb100/tel-plugins/main/jev.ts",
    );
    expect(
      expandGithubSpecifier("github:bxb100/tel-plugins/dir/bql.ts@v1.2.0"),
    ).toBe(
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
          cron: "0 0 9 * * *",
          delay: 15,
          run() {},
        },
      ],
      "tasks.ts",
    );
    expect(list).toHaveLength(1);
    expect(list[0]!.chatId).toBe("123456");
    expect(list[0]!.delay).toBe(15);

    const single = validateTasks(
      { name: "solo", chatName: "@solo", run() {} },
      "single.ts",
    );
    expect(single).toHaveLength(1);
    expect(single[0]!.chatName).toBe("@solo");
  });

  test("rejects invalid task configs", () => {
    expect(() =>
      validateTasks([{ name: "a", chat_id: "1" }], "bad.ts"),
    ).toThrow(/run\(tg, host\)/);

    expect(() =>
      validateTasks(
        [
          { name: "dup", chat_id: "1", run() {} },
          { name: "dup", chat_id: "2", run() {} },
        ],
        "dup.ts",
      ),
    ).toThrow(/duplicate task name/);

    expect(() =>
      validateTasks(
        [{ name: "c", chat_id: "1", cron: "bad", run() {} }],
        "cron.ts",
      ),
    ).toThrow(/invalid cron/);

    expect(() => validateTasks([{ name: "c", run() {} }], "nochat.ts")).toThrow(
      /chat_id/,
    );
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

  test("loads all doc/examples/*.ts cleanly", async () => {
    const files = readdirSync("doc/examples")
      .filter((f) => f.endsWith(".ts"))
      .sort();
    expect(files).toEqual([
      "basic.ts",
      "browserless.ts",
      "jev.ts",
      "llm.ts",
      "webview-api.ts",
    ]);

    for (const file of files) {
      const tasks = await loadConfig(`doc/examples/${file}`);
      expect(tasks.length).toBeGreaterThanOrEqual(1);
    }
  });

  test("loads standalone tasks.ts outside repo importing tel/* and remote HTTP TS", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Response(
          `export function formatCode(code: string): string { return "CODE:" + code; }`,
          { headers: { "Content-Type": "application/typescript" } },
        );
      },
    });

    const externalFile = join(
      tmpdir(),
      `tel-standalone-${Date.now()}-${Math.random().toString(16).slice(2)}.ts`,
    );
    writeFileSync(
      externalFile,
      `
      import { defineTasks } from "tel";
      import { browserless } from "tel/browserless";
      import { formatCode } from "http://127.0.0.1:${server.port}/plugin.ts";

      export default defineTasks([
        {
          name: "external_ts_task",
          chat_id: "999",
          async run(tg) {
            void browserless;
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
          async sendText(text) {
            sent.push(text);
            return { id: 1, text };
          },
        } as never,
        {} as never,
      );
      expect(sent).toEqual(["CODE:42"]);
    } finally {
      server.stop(true);
      rmSync(externalFile, { force: true });
    }
  });
});
