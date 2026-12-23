import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const JS_ROOT = import.meta.dir;

const BUILTIN_MODULES: Record<string, string> = {
  tel: resolve(JS_ROOT, "index.ts"),
  "tel/host": resolve(JS_ROOT, "host.ts"),
  "tel/browserless": resolve(JS_ROOT, "plugins", "browserless.ts"),
  "tel/jev": resolve(JS_ROOT, "plugins", "jev.ts"),
  "tel/llm": resolve(JS_ROOT, "plugins", "llm.ts"),
  "tel/webview": resolve(JS_ROOT, "plugins", "webview.ts"),
  tgsign: resolve(JS_ROOT, "index.ts"),
  "tgsign/host": resolve(JS_ROOT, "host.ts"),
  "tgsign/browserless": resolve(JS_ROOT, "plugins", "browserless.ts"),
  "tgsign/jev": resolve(JS_ROOT, "plugins", "jev.ts"),
  "tgsign/llm": resolve(JS_ROOT, "plugins", "llm.ts"),
  "tgsign/webview": resolve(JS_ROOT, "plugins", "webview.ts"),
};

const REMOTE_NAMESPACE = "tel-remote";
const REMOTE_TIMEOUT_MS = 30_000;

export interface LoaderOptions {
  githubToken?: string;
}

const remoteCache = new Map<string, string>();

/**
 * Expands `github:owner/repo/path/to/file.ts[@ref]` to raw.githubusercontent.com.
 */
export function expandGithubSpecifier(specifier: string): string {
  if (!specifier.startsWith("github:")) {
    throw new Error(`invalid github specifier: ${specifier}`);
  }
  const rest = specifier.slice("github:".length);
  const atIndex = rest.lastIndexOf("@");
  let pathPart = rest;
  let gitRef = "main";

  if (atIndex > 0) {
    const candidateRef = rest.slice(atIndex + 1);
    if (candidateRef && !candidateRef.includes("/")) {
      pathPart = rest.slice(0, atIndex);
      gitRef = candidateRef;
    }
  }

  const slash1 = pathPart.indexOf("/");
  const slash2 = slash1 >= 0 ? pathPart.indexOf("/", slash1 + 1) : -1;
  const owner = slash1 >= 0 ? pathPart.slice(0, slash1) : "";
  const repo = slash2 >= 0 ? pathPart.slice(slash1 + 1, slash2) : "";
  const filePath = slash2 >= 0 ? pathPart.slice(slash2 + 1) : "";

  if (!owner || !repo || !filePath) {
    throw new Error(`invalid github specifier \`${specifier}\`: expected \`github:owner/repo/path/to/file.ts[@ref]\``);
  }

  return `https://raw.githubusercontent.com/${owner}/${repo}/${gitRef}/${filePath}`;
}

function inferLoader(url: string): "ts" | "tsx" | "js" | "jsx" | "json" {
  const pathname = new URL(url).pathname.toLowerCase();
  if (pathname.endsWith(".tsx")) return "tsx";
  if (pathname.endsWith(".ts") || pathname.endsWith(".mts")) return "ts";
  if (pathname.endsWith(".jsx")) return "jsx";
  if (pathname.endsWith(".json")) return "json";
  return "js";
}

async function fetchRemoteModule(url: string, options?: LoaderOptions): Promise<string> {
  const cached = remoteCache.get(url);
  if (cached !== undefined) {
    return cached;
  }

  const parsed = new URL(url);
  const headers: Record<string, string> = {};
  const token = options?.githubToken?.trim();
  if ((parsed.hostname === "raw.githubusercontent.com" || parsed.hostname === "github.com") && token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`remote module \`${url}\` returned HTTP ${response.status}: ${body}`);
  }

  remoteCache.set(url, body);
  return body;
}

function createTelBundlerPlugin(options?: LoaderOptions): Bun.BunPlugin {
  return {
    name: "tel-module-resolver",
    setup(build) {
      // Built-in `tel` / `tgsign` modules (works for standalone tasks.ts anywhere on disk)
      build.onResolve({ filter: /^(?:tel|tgsign)(\/.*)?$/ }, (args) => {
        const target = BUILTIN_MODULES[args.path];
        if (!target) {
          throw new Error(
            `unknown built-in module \`${args.path}\`; available: ${Object.keys(BUILTIN_MODULES).join(", ")}`,
          );
        }
        return { path: target };
      });

      // `github:owner/repo/path[@ref]` shorthand
      build.onResolve({ filter: /^github:/ }, (args) => {
        const url = expandGithubSpecifier(args.path);
        return { path: url, namespace: REMOTE_NAMESPACE };
      });

      // Direct HTTP(S) URLs
      build.onResolve({ filter: /^https?:\/\// }, (args) => {
        return { path: args.path, namespace: REMOTE_NAMESPACE };
      });

      // Relative imports inside a remote module
      build.onResolve({ filter: /^\.\.?\//, namespace: REMOTE_NAMESPACE }, (args) => {
        const joined = new URL(args.path, args.importer).toString();
        return { path: joined, namespace: REMOTE_NAMESPACE };
      });

      build.onLoad({ filter: /.*/, namespace: REMOTE_NAMESPACE }, async (args) => {
        const contents = await fetchRemoteModule(args.path, options);
        return {
          contents,
          loader: inferLoader(args.path),
        };
      });
    },
  };
}

/**
 * Bundles `fullPath` in memory using `Bun.build` so standalone `tasks.ts` /
 * `tasks.js` files anywhere on disk can import `tel`, `tel/*`, `https://...`,
 * and `github:...` without requiring `node_modules`, then evaluates it as ESM.
 */
export async function importConfigModule(fullPath: string, options?: LoaderOptions): Promise<{ default?: unknown }> {
  const result = await Bun.build({
    entrypoints: [fullPath],
    target: "bun",
    format: "esm",
    plugins: [createTelBundlerPlugin(options)],
  });

  if (!result.success) {
    const details = result.logs.map((entry) => entry.message || JSON.stringify(entry)).join("\n");
    throw new Error(`failed to load config \`${fullPath}\`:\n${details}`);
  }

  const output = result.outputs[0];
  if (!output) {
    throw new Error(`failed to load config \`${fullPath}\`: empty bundle output`);
  }

  const code = await output.text();
  const tmpFile = join(tmpdir(), `tel-config-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`);
  writeFileSync(tmpFile, code, "utf8");
  try {
    return (await import(pathToFileURL(tmpFile).href)) as { default?: unknown };
  } finally {
    rmSync(tmpFile, { force: true });
  }
}
