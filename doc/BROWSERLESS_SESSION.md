# Browserless Session Reuse

`tgsign/browserless` (alias `tel/browserless`) is a built-in Bun TypeScript plugin backed by native `fetch`, `URL`, and `AbortSignal.timeout`.

## Overview

1. Configure `browserless: { token: "..." }` in `Operator.from(config)` (or call `createBrowserless({ token: "..." })` directly) to get a callable lambda instance.
2. Call `host.browserless.openWebApp(...)` (or `host.browserless({ ... })`) with a `reconnect(timeout: ...)` mutation to obtain `reconnect.browserQLEndpoint`.
3. Pass that endpoint as `url` to subsequent `host.browserless({ url, ... })` calls to reuse the same browser session (cookies and login state stay intact).
4. When bound through `Operator.from(config).run(tasks)` / `host.browserless`, `tg` is already bound so Telegram MiniApp links (`https://t.me/<bot>/<app>`) and `queryId` keep-alive work automatically. For standalone `createBrowserless({ token })`, pass `tg` in config, `.bind(tg)`, or per-call options.

## Example

```ts
import { Operator } from "tgsign";

const op = Operator.from({
    session_path: "session.sqlite",
    browserless: {
        token: "YOUR_BROWSERLESS_TOKEN",
    },
});

await op.run([
    {
        name: "verify_flow",
        chat_id: "123456789",
        async run(tg, host) {
            await tg.sendText("/start");
            const open = await tg.click("📱");

            const go = await host.browserless.openWebApp<{
                reconnect: { browserQLEndpoint: string };
            }>(open, {
                operationName: "Go",
                query: `
          mutation Go($url: String!) {
            goto(url: $url, waitUntil: networkIdle) { status }
            reconnect(timeout: 30000) { browserQLEndpoint }
          }
        `,
            });

            const scrape = await host.browserless<{ text: { text: string } }>({
                url: go.reconnect.browserQLEndpoint,
                operationName: "Scrape",
                query: `
          mutation Scrape {
            text(selector: ".verify-code") { text }
          }
        `,
            });

            await tg.sendText(`验证码是 ${scrape.text.text}`);
        },
    },
]);
```

## Options

`createBrowserless(config)`:

- `token`: Browserless API token (required).
- `url`: Default endpoint URL. Defaults to `https://production-sfo.browserless.io/stealth/bql?humanlike=true`.
- `timeoutMs`: Default request timeout in milliseconds (defaults to `180000`).
- `tg`: Optional bound `tg` handle for MiniApp resolution and `prolongWebView` keep-alive.

Per-call `host.browserless(options)` / `openWebApp(source, options)`:

- `query`: GraphQL / BQL query or mutation string.
- `operationName` (or `operation_name`): Optional GraphQL operation name.
- `url`: Endpoint URL override (for `reconnect.browserQLEndpoint`).
- `variables`: Optional GraphQL variables object.
- `tg`: Optional `tg` override; when present, string values in `variables` are resolved through `tg.resolveMiniApp(...)`.
- `timeoutMs`: Request timeout override in milliseconds.
