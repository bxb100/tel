import { defineConfig } from "vite-plus";

export default defineConfig({
  create: {
    templates: [
      {
        name: "tel-config",
        description: "Generate a tel TypeScript task configuration (tasks.ts)",
        template: "./generators/tel-config",
      },
    ],
  },
  staged: {
    "*": "vp check --fix",
  },
  fmt: {
    ignorePatterns: ["prek.toml", "renovate.json"],
  },
  lint: {
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
  },
});
