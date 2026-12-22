This is a Telegram MTProto API CLI built on a **Bun runtime + Rust `napi-rs` host** architecture:

- **Rust native addon (`native/tel.node`)**: owns Telegram MTProto ([grammers](https://codeberg.org/Lonami/grammers)) and SQLite session storage (`rusqlite`).
- **Bun TypeScript runtime (`js/`)**: owns CLI commands, single-file `tasks.ts` / `tasks.js` execution, virtual/remote module resolution (`Bun.build`), cron scheduling, and non-Telegram plugins (`tel/browserless`, `tel/jev`, `tel/llm`, `tel/webview`).

app_id: `9911045`
api_hash: `45ae393448c97ddbd6c74d02b31ea024`

## Commands

Run via `./tel` (in release tarball) or `bun run js/cli.ts`:

### Login

`tel login` — Log in interactively and store session metadata (`session.db` + `.tel/sessions/*.sqlite`).

### Logout

`tel logout` — Log out and remove stored session files and metadata.

### Config

- `tel config --validate [tasks.ts]` (`-v`): Load and validate a TS/JS configuration file (syntax, imports, exported task objects, `cron` expressions, and `run(tg, host)` functions) without connecting to Telegram. Defaults to `tasks.ts`.

### Run

- `--config`: Path to TS/JS task configuration file (defaults to `tasks.ts`).
- `--user`: Optional stored login user id. If omitted alongside `--session-path`, uses the single stored login; fails when multiple sessions exist.
- `--session-path`: Optional path to an existing grammers SQLite session file (also read from `SESSION_PATH`).
- `--task`: Optional task name filter; if omitted, runs all exported tasks in order.

## Configuration (`tasks.ts` / `tasks.js`)

The config file is a standard TypeScript or JavaScript ES module whose `default` export is a task object or an array of tasks:

```ts
import { defineTasks } from "tel";
import { createWebAppClient, openWebAppInBrowserless } from "tel/webview";

export default defineTasks([
  {
    name: "web_checkin",
    chat_id: "123456789", // optional if chat_name is set
    chat_name: "@some_bot", // fallback to resolveUsername when missing from dialogs
    cron: "0 0 9 * * *", // optional 5-field or 6-field UTC cron trigger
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

### Bun Runtime & Plugins

Because tasks run directly in Bun, full Web/Node/Bun APIs (`fetch`, `URL`, `WebSocket`, `crypto`, `Bun.env`, `Bun.sleep`, npm packages) are available natively.

Built-in virtual modules (automatically resolved via `Bun.build`, even for standalone `tasks.ts` files outside `node_modules`):

- `tel`: `defineTasks`, TypeScript types, host helpers, and all built-in plugins
- `tel/host`: `{ env, sleep, randomDelay, fetch, log }`
- `tel/browserless`: `browserless(options)`
- `tel/jev`: `jevClick(tg, options)`
- `tel/llm`: `llmAction(tg, promptOrOptions)`
- `tel/webview`: `parseWebAppUrl`, `createWebAppClient`, `openWebAppInBrowserless`, `withWebViewKeepAlive`, `WEBVIEW_BRIDGE_INIT_SCRIPT`

Remote ESM imports (`https://...`, `http://...`, and `github:owner/repo/path/to/file.ts[@ref]` with automatic `GITHUB_TOKEN` auth) are also supported out of the box.

## Code Generator (`vp create tel-config`)

A Vite+ Bingo code generator lives in `generators/tel-config/` (registered in `vite.config.ts` under `create.templates`) for scaffolding `tasks.ts` configs from presets (`basic`, `browserless`, `webview-api`, `jev`, `llm`):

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

Feature-focused examples live in `doc/examples/`:

- `doc/examples/basic.ts`: `sendText`, `sendDice`, `click`, `cron`, `delay`
- `doc/examples/browserless.ts`: Inline WebView / MiniApp + Browserless session reuse (`reconnect`) & `queryId` keep-alive
- `doc/examples/webview-api.ts`: Direct WebApp backend API auth via `#tgWebAppData` (`createWebAppClient`)
- `doc/examples/jev.ts`: System One / JEV smart inline button selection (`jevClick`)
- `doc/examples/llm.ts`: OpenAI-compatible LLM tool calling (`llmAction`)

## GitHub Actions Usage

Release artifacts (`tel-linux-x86_64.tar.gz`) bundle `native/tel.node`, `js/`, `package.json`, and an executable `tel` wrapper script. No `bun install` is needed:

```yaml
- uses: oven-sh/setup-bun@v2
- run: ./tel run --config tasks.ts --session-path session.sqlite
```
