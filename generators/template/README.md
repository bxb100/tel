# @tgsign/create Generator

Vite+ code generator (powered by Bingo) for quickly scaffolding self-running `tel` TypeScript task projects (`package.json`, `tsconfig.json`, `tasks.ts`, `.gitignore`).

## Usage

### Interactive

```bash
# Inside the repository
vp create @tgsign

# Anywhere via npm (@tgsign/create)
vp create @tgsign
# or
bun create @tgsign
```

### Non-interactive

For local Bingo generators, pass generator options (including `--directory`) after `--`:

```bash
vp create @tgsign --no-interactive -- \
  --directory ../my-config \
  --name daily_checkin \
  --preset browserless \
  --chat-name @example_bot \
  --command /checkin \
  --button-key 签到 \
  --delay 30 \
  --tel-source npm
```

### Controlling the `tel` Dependency (`--tel-source`)

Generated projects include `package.json` (with `tel` and `@types/bun`) and `tsconfig.json` so IDEs, TypeScript, and Bun resolve full types for `tel` and `tel/*`:

- `local` (default inside this repository): `file:` dependency pointing to this local repository
- `npm` (default when installed from npm): `npm:tgsign@^<version>` (installs prebuilt `@tgsign/lib-<platform-arch-abi>` native addons automatically)
- `github`: `github:bxb100/tel` (tracks TypeScript sources from Git; useful for `--validate` / type-checking or with a local build via `--native-path`)
- `github:<owner>/<repo>[#ref]`: explicit GitHub repository / branch / tag (same Git source semantics as `github`)
- `file:<path>` or relative/absolute path (e.g. `../tel`): normalized to `file:<path>`
- Semver range / dist-tag (e.g. `^0.1.0`, `latest`): resolved to `npm:tgsign@<spec>`

### Run or Bundle

Generated `tasks.ts` files call `await Operator.from({ session_path, ... }).run([...])` directly, so they can be executed directly or bundled into a single JS file without an external runner CLI (only the native addon stays external, resolved from `@tgsign/lib-<platform-arch-abi>`):

```bash
# Install `tel` and `@types/bun` for IDE types and local execution
bun install

# Validate locally
bun tasks.ts --validate

# Run directly
bun tasks.ts --session-path session.sqlite

# Bundle into a single JS file for deployment
bun build tasks.ts --target=bun --outfile dist/tasks.js

# Run from inside the installed project (native resolves from @tgsign/lib-<abi>)
bun dist/tasks.js --session-path session.sqlite
```

### Presets

- `basic`: `sendText` + `click`
- `browserless`: Inline WebView / MiniApp + `host.browserless.openWebApp` + `reconnect` session reuse
- `webview-api`: Inline WebView / MiniApp + `createWebAppClient` direct API auth (no browser)
- `jev`: System One / JEV smart inline button selection (`host.jev`)
- `llm`: OpenAI-compatible LLM tool calling (`host.llm`)
