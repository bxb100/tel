import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import generatorPkg from "../generators/template/package.json" with { type: "json" };
import {
  DEFAULT_GITHUB_REPO,
  MAIN_NPM_PACKAGE,
  PRESETS,
  renderEnvExample,
  renderPackageJson,
  renderTaskConfig,
  renderTsConfig,
  resolveTelDependency,
  TEL_REPO_ROOT,
  toPackageName,
  type TelPreset,
} from "../generators/template/src/template.ts";
import { loadConfig } from "../js/runner.ts";

describe("generator template", () => {
  for (const preset of PRESETS) {
    test(`renders valid tel config for preset \`${preset}\``, async () => {
      const code = renderTaskConfig({
        name: `task_${preset.replace("-", "_")}`,
        preset,
        chatId: "123456789",
        chatName: "@example_bot",
        command: "/checkin",
        buttonKey: "签到",
        delay: 15,
        filename: "tasks.ts",
        telSource: "local",
      });

      const tmpFile = join(tmpdir(), `tel-gen-${preset}-${Date.now()}-${Math.random().toString(16).slice(2)}.ts`);
      writeFileSync(tmpFile, code, "utf8");

      try {
        const tasks = await loadConfig(tmpFile);
        expect(tasks).toHaveLength(1);
        expect(tasks[0]!.name).toBe(`task_${preset.replace("-", "_")}`);
        expect(tasks[0]!.chatId).toBe("123456789");
        expect(tasks[0]!.chatName).toBe("@example_bot");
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

  test("normalizes package names and resolves tel dependency sources", () => {
    expect(toPackageName("Daily Checkin")).toBe("daily-checkin");
    expect(toPackageName("一只猫")).toBe("tel-tasks");
    expect(toPackageName("task_webview_api")).toBe("task_webview_api");

    // Local relative paths within 2 parent hops
    expect(resolveTelDependency("local", join(TEL_REPO_ROOT, "my-config"))).toBe("file:..");
    expect(resolveTelDependency("local", resolve(TEL_REPO_ROOT, "../sibling-config"))).toBe("file:../tel");
    // Local fallback to absolute path when target directory is far away or unspecified
    expect(resolveTelDependency("local")).toBe(`file:${TEL_REPO_ROOT.replaceAll("\\", "/")}`);

    // GitHub shorthand and explicit refs
    expect(resolveTelDependency("github")).toBe(`github:${DEFAULT_GITHUB_REPO}`);
    expect(resolveTelDependency("github:octocat/tel#v1.0.0")).toBe("github:octocat/tel#v1.0.0");

    // Explicit paths, npm aliases, and semver ranges
    expect(resolveTelDependency("../custom-tel")).toBe("file:../custom-tel");
    expect(resolveTelDependency("file:../custom-tel")).toBe("file:../custom-tel");
    expect(resolveTelDependency("npm")).toBe(`npm:${MAIN_NPM_PACKAGE}@^${generatorPkg.version}`);
    expect(resolveTelDependency("^0.2.0")).toBe(`npm:${MAIN_NPM_PACKAGE}@^0.2.0`);
    expect(resolveTelDependency("latest")).toBe(`npm:${MAIN_NPM_PACKAGE}@latest`);
    expect(resolveTelDependency("npm:tgsign@0.1.0")).toBe("npm:tgsign@0.1.0");

    const pkg = JSON.parse(renderPackageJson({ name: "一只猫", filename: "my-tasks.ts", telSource: "github" })) as {
      name: string;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
      scripts: Record<string, string>;
    };
    expect(pkg.name).toBe("tel-tasks");
    expect(pkg.dependencies.tel).toBe(`github:${DEFAULT_GITHUB_REPO}`);
    expect(pkg.devDependencies["@types/bun"]).toBeTruthy();
    expect(pkg.scripts.validate).toBe("bun my-tasks.ts --validate");
    expect(pkg.scripts.build).toBe("bun build my-tasks.ts --target=bun --outfile dist/my-tasks.js");

    const tsconfig = JSON.parse(renderTsConfig()) as {
      compilerOptions: { types: string[]; moduleResolution: string };
    };
    expect(tsconfig.compilerOptions.types).toEqual(["bun"]);
    expect(tsconfig.compilerOptions.moduleResolution).toBe("bundler");
  });

  test("runs generator CLI end-to-end with package.json, tsconfig.json, and --tel-source", async () => {
    const outDir = join(tmpdir(), `tel-gen-cli-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const binPath = resolve("generators/template/bin/index.ts");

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
          "--tel-source",
          "github",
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
      expect(existsSync(join(outDir, "package.json"))).toBe(true);
      expect(existsSync(join(outDir, "tsconfig.json"))).toBe(true);
      expect(existsSync(join(outDir, ".gitignore"))).toBe(true);
      expect(existsSync(join(outDir, ".env.example"))).toBe(true);
      expect(existsSync(join(outDir, ".tel-generator.json"))).toBe(true);

      const generatedPkg = JSON.parse(readFileSync(join(outDir, "package.json"), "utf8")) as {
        name: string;
        dependencies: Record<string, string>;
        devDependencies: Record<string, string>;
      };
      expect(generatedPkg.name).toBe("my_checkin");
      expect(generatedPkg.dependencies.tel).toBe(`github:${DEFAULT_GITHUB_REPO}`);
      expect(generatedPkg.devDependencies["@types/bun"]).toBeTruthy();

      const tasks = await loadConfig(join(outDir, "tasks.ts"));
      expect(tasks).toHaveLength(1);
      expect(tasks[0]!.name).toBe("my_checkin");
      expect(tasks[0]!.chatName).toBe("@webapp_bot");
      expect(tasks[0]!.delay).toBe(20);

      const meta = JSON.parse(readFileSync(join(outDir, ".tel-generator.json"), "utf8")) as {
        preset: string;
        name: string;
        telSource: string;
      };
      expect(meta.preset).toBe("webview-api");
      expect(meta.name).toBe("my_checkin");
      expect(meta.telSource).toBe("github");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  test(
    "generated local project installs, validates, bundles, and type-checks cleanly",
    () => {
      const outDir = join(tmpdir(), `tel-gen-local-${Date.now()}-${Math.random().toString(16).slice(2)}`);
      const binPath = resolve("generators/template/bin/index.ts");

      try {
        const gen = Bun.spawnSync(
          [
            "node",
            binPath,
            "--directory",
            outDir,
            "--name",
            "standalone_webview",
            "--preset",
            "webview-api",
            "--tel-source",
            "local",
            "--skip-requests",
            "--skip-scripts",
          ],
          {
            env: { ...process.env, VP_CREATE_INTERACTIVE: "0" },
            stdout: "pipe",
            stderr: "pipe",
          },
        );
        expect(gen.exitCode).toBe(0);

        const install = Bun.spawnSync(["bun", "install", "--prefer-offline"], {
          cwd: outDir,
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(install.exitCode).toBe(0);

        const tsc = Bun.spawnSync([resolve("node_modules/.bin/tsc"), "--noEmit"], {
          cwd: outDir,
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(tsc.exitCode).toBe(0);

        const validate = Bun.spawnSync(["bun", "tasks.ts", "--validate"], {
          cwd: outDir,
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(validate.exitCode).toBe(0);
        expect(validate.stdout.toString()).toContain("Configuration is valid (1 task(s)).");

        const bundle = Bun.spawnSync(["bun", "build", "tasks.ts", "--target=bun", "--outfile", "dist/tasks.js"], {
          cwd: outDir,
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(bundle.exitCode).toBe(0);
        expect(existsSync(join(outDir, "dist/tasks.js"))).toBe(true);

        // Decoy index.js in project root must NOT be loaded by bundled dist/tasks.js;
        // native binding should resolve via `tgsign/binding` / `tel/binding`.
        writeFileSync(join(outDir, "index.js"), 'throw new Error("loaded decoy project index.js");\n', "utf8");
        const runBundle = Bun.spawnSync(["bun", "dist/tasks.js", "--user", "999999999"], {
          cwd: outDir,
          env: { ...process.env, SESSION_PATH: "" },
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(runBundle.exitCode).toBe(1);
        expect(runBundle.stderr.toString()).toContain("no stored session for user 999999999");
      } finally {
        rmSync(outDir, { recursive: true, force: true });
      }
    },
    { timeout: 30_000 },
  );

  test("bundles self-running tasks.ts into a tasks.js that validates and shows help in an isolated dir", () => {
    const outDir = join(tmpdir(), `tel-bundle-run-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    mkdirSync(outDir, { recursive: true });
    const bundlePath = join(outDir, "tasks.js");

    try {
      const build = Bun.spawnSync(
        ["bun", "build", resolve("doc/examples/browserless.ts"), "--target=bun", "--outfile", bundlePath],
        { stdout: "pipe", stderr: "pipe" },
      );
      expect(build.exitCode).toBe(0);
      expect(existsSync(bundlePath)).toBe(true);

      const validate = Bun.spawnSync(["bun", bundlePath, "--validate"], {
        cwd: outDir,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(validate.exitCode).toBe(0);
      expect(validate.stdout.toString()).toContain("Configuration is valid (1 task(s)).");

      const help = Bun.spawnSync(["bun", bundlePath, "--help"], {
        cwd: outDir,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(help.exitCode).toBe(0);
      expect(help.stdout.toString()).toContain("inline_webview_browserless");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  test("compiled @tgsign/create bundle runs under node with --tel-source npm and local", () => {
    const distBin = resolve("generators/template/dist/index.mjs");
    expect(existsSync(distBin)).toBe(true);

    const npmOutDir = join(tmpdir(), `tel-gen-dist-npm-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const localOutDir = join(tmpdir(), `tel-gen-dist-local-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const posOutDir = join(tmpdir(), `tel-gen-dist-pos-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    try {
      const npmProc = Bun.spawnSync(
        [
          "node",
          distBin,
          "--directory",
          npmOutDir,
          "--name",
          "npm_checkin",
          "--preset",
          "basic",
          "--tel-source",
          "npm",
          "--skip-requests",
          "--skip-scripts",
        ],
        {
          env: { ...process.env, VP_CREATE_INTERACTIVE: "0" },
          stdout: "pipe",
          stderr: "pipe",
        },
      );

      expect(npmProc.exitCode).toBe(0);
      const npmPkg = JSON.parse(readFileSync(join(npmOutDir, "package.json"), "utf8")) as {
        dependencies: Record<string, string>;
      };
      expect(npmPkg.dependencies.tel).toBe(`npm:${MAIN_NPM_PACKAGE}@^${generatorPkg.version}`);

      const localProc = Bun.spawnSync(
        [
          "node",
          distBin,
          "--directory",
          localOutDir,
          "--name",
          "local_checkin",
          "--preset",
          "basic",
          "--chat-name",
          "@local_bot",
          "--tel-source",
          "local",
          "--skip-requests",
          "--skip-scripts",
        ],
        {
          env: { ...process.env, VP_CREATE_INTERACTIVE: "0" },
          stdout: "pipe",
          stderr: "pipe",
        },
      );

      expect(localProc.exitCode).toBe(0);
      const localPkg = JSON.parse(readFileSync(join(localOutDir, "package.json"), "utf8")) as {
        dependencies: Record<string, string>;
      };
      expect(localPkg.dependencies.tel).toStartWith("file:");

      const posProc = Bun.spawnSync(
        [
          "node",
          distBin,
          posOutDir,
          "--name",
          "pos_checkin",
          "--preset",
          "basic",
          "--tel-source",
          "npm",
          "--skip-requests",
          "--skip-scripts",
        ],
        {
          env: { ...process.env, VP_CREATE_INTERACTIVE: "0" },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      expect(posProc.exitCode).toBe(0);
      expect(existsSync(join(posOutDir, "package.json"))).toBe(true);
      expect(existsSync(join(posOutDir, "tasks.ts"))).toBe(true);
    } finally {
      rmSync(npmOutDir, { recursive: true, force: true });
      rmSync(localOutDir, { recursive: true, force: true });
      rmSync(posOutDir, { recursive: true, force: true });
    }
  });
});
