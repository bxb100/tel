This is a Telegram MTProto API CLI and Bun library built on a **Bun runtime + Rust `napi-rs` host** architecture:

- **Rust native addon (`napi-rs`, loaded via the generated `index.js`)**: owns Telegram MTProto ([grammers](https://codeberg.org/Lonami/grammers)) and SQLite session storage (`rusqlite`).
- **Bun TypeScript library & CLI (`js/`)**: provides the explicit `Operator.from(config).run(tasks)` entrypoint (directly runnable via `bun tasks.ts` or bundled into a single `tasks.js` with `bun build`), plus built-in callable plugins (`tgsign/browserless`, `tgsign/jev`, `tgsign/llm`, `tgsign/webview`; `"tel"` / `"tel/*"` aliases are also supported in `@tgsign/create` projects, inside this repo, and under `tgsign run`).

default `apiId`: `9911045`
default `apiHash`: `45ae393448c97ddbd6c74d02b31ea024`

## Configuration (`tasks.ts`) — `Operator.from(config).run(tasks)`

Write `tasks.ts` with `Operator.from(config).run([...])` from `"tgsign"` (or `"tel"` in `@tgsign/create` projects). `session_path` is required on `config`, and only plugins explicitly provided in `config` are instantiated on `op`, `op.host`, and task `host` with full TypeScript type narrowing:

```ts
import { Operator } from "tgsign";
import { createWebAppClient } from "tgsign/webview";

const op = Operator.from({
    session_path: "session.sqlite",
    browserless: {
        token: "YOUR_BROWSERLESS_TOKEN",
    },
});

await op.run([
    {
        name: "web_checkin",
        chat_id: "123456789", // optional if chat_name is set
        chat_name: "@some_bot", // fallback to resolveUsername when missing from dialogs
        delay: 30, // optional random startup delay in seconds (1..=delay)
        async run(tg, host) {
            await tg.sendText("/checkin");
            const btn = await tg.click("签到");

            // Mode 1: Direct backend API auth using `#tgWebAppData` (no browser)
            const api = createWebAppClient(btn);
            await api.json("/api/checkin", { method: "POST" });

            // Mode 2: Dynamic webpage via Browserless (auto MiniApp resolve + queryId keep-alive)
            await host.browserless.openWebApp(btn, {
                operationName: "Go",
                query: "mutation Go($url: String!) { goto(url: $url) { status } }",
            });
        },
    },
]);
```

Run or bundle directly with Bun (no external runner CLI needed):

```bash
# Validate tasks without connecting to Telegram
bun tasks.ts --validate

# Run directly
bun tasks.ts --session-path session.sqlite --task web_checkin

# Bundle the tasks file (SDK + plugins + JS deps) into a single tasks.js
bun build tasks.ts --target=bun --outfile dist/tasks.js

# Run the bundle from inside the installed project; the native addon resolves
# from `@tgsign/lib-<platform-arch-abi>` via normal node_modules resolution
bun dist/tasks.js --session-path session.sqlite
```

## CLI Commands (Optional)

Run via `tgsign` (installed from npm) or `bun run js/cli.ts`:

- `tgsign login [--api-id <id>] [--api-hash <hash>] [--native-path <path>]` — Log in interactively and store session metadata (`session.db` + `.tel/sessions/*.sqlite`).
- `tgsign logout [--native-path <path>]` — Log out and remove stored session files and metadata.
- `tgsign config --validate [tasks.ts] [--github-token <token>]` (`-v`) — Validate either `Operator.from(config).run([...])` or `export default` task files.
- `tgsign run [--config tasks.ts] [--user <id>] [--session-path <path>] [--task <name>] [--api-id <id>] [--api-hash <hash>] [--github-token <token>] [--native-path <path>]` — Run unbundled task files via `Bun.build` loader.

### Host APIs (Rust `napi-rs` -> `tg`)

- `tg.sendText(text)` -> `Promise<{ id, text }>`
- `tg.sendDice(emoticon = "🎲")` -> `Promise<{ id, emoticon }>`
- `tg.click(key, { timeoutMs?, webView? }?)` -> `Promise<{ kind: "answer" | "url" | "webview", value, queryId?, fullsize?, fullscreen? }>`
- `tg.waitInlineKeyboard({ timeoutMs?, key? }?)` -> `Promise<{ messageId, text, buttons: [{ index, text, kind, url? }] }>`
- `tg.clickButton(messageId, index, { webView? }?)` -> `Promise<ClickResult>`
- `tg.requestWebView(url?, options?)` -> `Promise<WebViewResult>` (`messages.requestWebView`)
- `tg.openMiniApp(url, options?)` -> `Promise<WebViewResult>` (`messages.requestAppWebView`)
- `tg.resolveMiniApp(url, options?)` -> `Promise<string>` (returns signed URL if MiniApp link, else unchanged)
- `tg.prolongWebView(queryId, { bot?, silent? }?)` -> `Promise<boolean>` (`messages.prolongWebView`)
- `tg.sendWebViewData(buttonText, data, { bot? }?)` -> `Promise<void>` (`messages.sendWebViewData`)
- `tg.invokeWebViewCustomMethod(method, paramsJson, { bot? }?)` -> `Promise<string>` (`bots.invokeWebViewCustomMethod`)

### Built-in Modules

- `tgsign` (alias `tel`): `Operator`, `defineTasks`, `validateTasks`, `login`, `logout`, types, host helpers, and all built-in plugin factories
- `tgsign/host`: `{ createHost, bindHost, sleep, randomDelay, fetch, log }`
- `tgsign/browserless`: `createBrowserless(config)`, `openWebAppInBrowserless(source, options)`, `appendToken`
- `tgsign/jev`: `createJev(config)` (returns callable `JevFn` or `BoundJevFn` when `tg` is passed)
- `tgsign/llm`: `createLlm(config)` (returns callable `LlmFn` or `BoundLlmFn` when `tg` is passed)
- `tgsign/webview`: `parseWebAppUrl`, `createWebAppClient`, `withWebViewKeepAlive`, `WEBVIEW_BRIDGE_INIT_SCRIPT`

## Code Generator (`vp create @tgsign`)

A Vite+ Bingo code generator lives in `generators/template/` (published to npm as `@tgsign/create` and registered in `vite.config.ts` under `create.templates`) for scaffolding self-running `tasks.ts` configs from presets (`basic`, `browserless`, `webview-api`, `jev`, `llm`):

```bash
# Interactive (local repo or npm @tgsign/create)
vp create @tgsign

# Non-interactive (pass generator options including --directory after --)
vp create @tgsign --no-interactive -- \
  --directory ../my-config \
  --name daily_checkin \
  --preset browserless \
  --chat-name @example_bot
```

## Packages & Releases

- `tgsign`: main SDK & CLI package on npm (`optionalDependencies` install `@tgsign/lib-<platform-arch-abi>` automatically)
- `@tgsign/lib-*`: prebuilt NAPI-RS native addons published across 8 targets (`darwin`, `linux` gnu/musl, `windows` x64/arm64)
- `@tgsign/create`: published Bingo generator (`vp create @tgsign` / `bun create @tgsign`)

## Examples

Feature-focused self-running examples live in `doc/examples/`:

- `doc/examples/basic.ts`: `sendText`, `sendDice`, `click`, `delay`
- `doc/examples/browserless.ts`: Inline WebView / MiniApp + `host.browserless.openWebApp` & `reconnect` session reuse
- `doc/examples/webview-api.ts`: Direct WebApp backend API auth via `#tgWebAppData` (`createWebAppClient`)
- `doc/examples/jev.ts`: System One / JEV smart inline button selection (`host.jev`)
- `doc/examples/llm.ts`: OpenAI-compatible LLM tool calling (`host.llm`)

## GitHub Actions Usage

The native addon is installed as the `@tgsign/lib-<platform-arch-abi>` optional dependency and resolved through `node_modules`. Install the package in your project, then run the tasks file directly:

```yaml
- uses: oven-sh/setup-bun@v2
- run: bun install
- run: bun tasks.ts --session-path session.sqlite
```

A lone `tasks.js` plus a raw `.node` file in an isolated directory is no longer supported; the bundle must run where `@tgsign/lib-<abi>` is installed.
