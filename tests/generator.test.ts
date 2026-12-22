import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  PRESETS,
  renderEnvExample,
  renderTaskConfig,
  type TelPreset,
} from "../generators/tel-config/src/template.ts";
import { loadConfig } from "../js/runner.ts";

describe("tel-config Vite+ generator template", () => {
  for (const preset of PRESETS) {
    test(`renders valid tel config for preset \`${preset}\``, async () => {
      const code = renderTaskConfig({
        name: `task_${preset.replace("-", "_")}`,
        preset,
        chatId: "123456789",
        chatName: "@example_bot",
        command: "/checkin",
        buttonKey: "签到",
        cron: "0 0 9 * * *",
        delay: 15,
        filename: "tasks.ts",
      });

      const tmpFile = join(
        tmpdir(),
        `tel-gen-${preset}-${Date.now()}-${Math.random().toString(16).slice(2)}.ts`,
      );
      writeFileSync(tmpFile, code, "utf8");

      try {
        const tasks = await loadConfig(tmpFile);
        expect(tasks).toHaveLength(1);
        expect(tasks[0]!.name).toBe(`task_${preset.replace("-", "_")}`);
        expect(tasks[0]!.chatId).toBe("123456789");
        expect(tasks[0]!.chatName).toBe("@example_bot");
        expect(tasks[0]!.cron).toBe("0 0 9 * * *");
        expect(tasks[0]!.delay).toBe(15);
      } finally {
        rmSync(tmpFile, { force: true });
      }
    });
  }

  test("renders preset-specific .env.example files", () => {
    const expected: Record<TelPreset, string[]> = {
      basic: ["SESSION_PATH="],
      browserless: ["SESSION_PATH=", "BROWSERLESS_TOKEN="],
      "webview-api": ["SESSION_PATH="],
      jev: ["SESSION_PATH=", "JEV_API_KEY="],
      llm: ["SESSION_PATH=", "OPENAI_API_KEY=", "OPENAI_MODEL="],
    };

    for (const [preset, tokens] of Object.entries(expected)) {
      const envText = renderEnvExample(preset as TelPreset);
      for (const token of tokens) {
        expect(envText).toContain(token);
      }
    }
  });

  test("runs generator CLI end-to-end in non-interactive setup mode", async () => {
    const outDir = join(
      tmpdir(),
      `tel-gen-cli-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    );
    const binPath = resolve("generators/tel-config/bin/index.ts");

    try {
      const proc = Bun.spawnSync(
        [
          "node",
          binPath,
          "--directory",
          outDir,
          "--name",
          "my_checkin",
          "--preset",
          "webview-api",
          "--chat-name",
          "@webapp_bot",
          "--command",
          "/start",
          "--button-key",
          "打开",
          "--delay",
          "20",
          "--skip-requests",
          "--skip-scripts",
        ],
        {
          env: { ...process.env, VP_CREATE_INTERACTIVE: "0" },
          stdout: "pipe",
          stderr: "pipe",
        },
      );

      expect(proc.exitCode).toBe(0);
      expect(existsSync(join(outDir, "tasks.ts"))).toBe(true);
      expect(existsSync(join(outDir, ".env.example"))).toBe(true);
      expect(existsSync(join(outDir, ".tel-generator.json"))).toBe(true);

      const tasks = await loadConfig(join(outDir, "tasks.ts"));
      expect(tasks).toHaveLength(1);
      expect(tasks[0]!.name).toBe("my_checkin");
      expect(tasks[0]!.chatName).toBe("@webapp_bot");
      expect(tasks[0]!.delay).toBe(20);

      const meta = JSON.parse(readFileSync(join(outDir, ".tel-generator.json"), "utf8")) as {
        preset: string;
        name: string;
      };
      expect(meta.preset).toBe("webview-api");
      expect(meta.name).toBe("my_checkin");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
