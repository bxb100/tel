# tel-config Generator

Vite+ code generator (powered by Bingo) for quickly scaffolding self-running `tel` TypeScript task files (`tasks.ts`).

## Usage

### Interactive

```bash
vp create tel-config
```

### Non-interactive

For local Bingo generators, pass generator options (including `--directory`) after `--`:

```bash
vp create tel-config --no-interactive -- \
  --directory ../my-config \
  --name daily_checkin \
  --preset browserless \
  --chat-name @example_bot \
  --command /checkin \
  --button-key 签到 \
  --delay 30
```

### Run or Bundle

Generated `tasks.ts` files call `await run([...])` directly, so they can be executed or bundled into a single standalone JS file without an external runner CLI:

```bash
# Validate locally
bun tasks.ts --validate

# Run directly
bun tasks.ts --session-path session.sqlite

# Bundle into a single JS file for GitHub Actions / R2
bun build tasks.ts --target=bun --outfile dist/tasks.js
bun dist/tasks.js --session-path session.sqlite
```

### Presets

- `basic`: `sendText` + `click`
- `browserless`: Inline WebView / MiniApp + `openWebAppInBrowserless` + `reconnect` session reuse
- `webview-api`: Inline WebView / MiniApp + `createWebAppClient` direct API auth (no browser)
- `jev`: System One / JEV smart inline button selection (`jevClick`)
- `llm`: OpenAI-compatible LLM tool calling (`llmAction`)
