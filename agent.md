This is a Telegram MTProto API CLI and Bun library built on a **Bun runtime + Rust `napi-rs` host** architecture:

- **Rust native addon (`tel.node`)**: owns Telegram MTProto ([grammers](https://codeberg.org/Lonami/grammers)) and SQLite session storage (`rusqlite`).
- **Bun TypeScript library & CLI (`js/`)**: provides a self-running `run([...])` entrypoint (directly runnable via `bun tasks.ts` or bundled into a single `tasks.js` with `bun build`), plus built-in plugins (`tel/browserless`, `tel/jev`, `tel/llm`, `tel/webview`).

app_id: `9911045`
api_hash: `45ae393448c97ddbd6c74d02b31ea024`

## Configuration (`tasks.ts`) — Direct Run & Bundle

Write `tasks.ts` with `await run([...])` from `"tel"`:

```ts
import { run } from "tel";
import { createWebAppClient, openWebAppInBrowserless } from "tel/webview";

await run([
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
      await openWebAppInBrowserless(btn, {
        tg,
        token: host.env("BROWSERLESS_TOKEN"),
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

# Bundle everything (tel SDK + plugins + npm deps) into one standalone tasks.js
bun build tasks.ts --target=bun --outfile dist/tasks.js

# Run bundled tasks.js anywhere alongside `tel.node` (or TEL_NATIVE_PATH)
bun dist/tasks.js --session-path session.sqlite
```

## CLI Commands (Optional)

Run via `./tel` (in `tel-linux-x86_64.tar.gz`) or `bun run js/cli.ts`:

- `tel login` — Log in interactively and store session metadata (`session.db` + `.tel/sessions/*.sqlite`).
- `tel logout` — Log out and remove stored session files and metadata.
- `tel config --validate [tasks.ts]` (`-v`) — Validate either self-running `await run([...])` or `export default` task files.
- `tel run [--config tasks.ts] [--user <id>] [--session-path <path>] [--task <name>]` — Run unbundled task files via `Bun.build` loader.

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

- `tel`: `run`, `runTasks`, `defineTasks`, `validateTasks`, `login`, `logout`, types, host helpers, and all built-in plugins
- `tel/host`: `{ env, sleep, randomDelay, fetch, log }`
- `tel/browserless`: `browserless(options)`
- `tel/jev`: `jevClick(tg, options)`
- `tel/llm`: `llmAction(tg, promptOrOptions)`
- `tel/webview`: `parseWebAppUrl`, `createWebAppClient`, `openWebAppInBrowserless`, `withWebViewKeepAlive`, `WEBVIEW_BRIDGE_INIT_SCRIPT`

## Code Generator (`vp create tel-config`)

A Vite+ Bingo code generator lives in `generators/tel-config/` (registered in `vite.config.ts` under `create.templates`) for scaffolding self-running `tasks.ts` configs from presets (`basic`, `browserless`, `webview-api`, `jev`, `llm`):

```bash
# Interactive
vp create tel-config

# Non-interactive (pass generator options including --directory after --)
vp create tel-config --no-interactive -- \
  --directory ../my-config \
  --name daily_checkin \
  --preset browserless \
  --chat-name @example_bot
```

## Examples

Feature-focused self-running examples live in `doc/examples/`:

- `doc/examples/basic.ts`: `sendText`, `sendDice`, `click`, `delay`
- `doc/examples/browserless.ts`: Inline WebView / MiniApp + Browserless session reuse (`reconnect`) & `queryId` keep-alive
- `doc/examples/webview-api.ts`: Direct WebApp backend API auth via `#tgWebAppData` (`createWebAppClient`)
- `doc/examples/jev.ts`: System One / JEV smart inline button selection (`jevClick`)
- `doc/examples/llm.ts`: OpenAI-compatible LLM tool calling (`llmAction`)

## GitHub Actions Usage

Release assets publish both `tel-linux-x86_64.node` (single native addon for bundled `tasks.js`) and `tel-linux-x86_64.tar.gz` (full CLI). For bundled configs, only `tel.node` + `tasks.js` + `session.sqlite` are needed:

```yaml
- uses: oven-sh/setup-bun@v2
- run: bun tasks.js --session-path session.sqlite
```
