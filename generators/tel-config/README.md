# tel-config Generator

Vite+ code generator (powered by Bingo) for quickly scaffolding `tel` TypeScript task configurations (`tasks.ts`).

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

### Presets

- `basic`: `sendText` + `click`
- `browserless`: Inline WebView / MiniApp + `openWebAppInBrowserless` + `reconnect` session reuse
- `webview-api`: Inline WebView / MiniApp + `createWebAppClient` direct API auth (no browser)
- `jev`: System One / JEV smart inline button selection (`jevClick`)
- `llm`: OpenAI-compatible LLM tool calling (`llmAction`)
