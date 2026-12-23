# Browserless Session Reuse

`tgsign/browserless` (alias `tel/browserless`) is a built-in Bun TypeScript plugin backed by native `fetch`, `URL`, and `AbortSignal.timeout`.

## Overview

1. Call `browserless({ ... })` with a `reconnect(timeout: ...)` mutation to obtain `reconnect.browserQLEndpoint`.
2. Pass that endpoint as `url` to subsequent `browserless({ url, ... })` calls to reuse the same browser session (cookies and login state stay intact).
3. Pass `tg` in options (or call `await tg.resolveMiniApp(url)` explicitly) when a variable contains a Telegram MiniApp URL (`https://t.me/<bot>/<app>`).

## Example

```ts
import { run } from "tgsign";
import { browserless } from "tgsign/browserless";
import { openWebAppInBrowserless } from "tgsign/webview";

await run([
    {
        name: "verify_flow",
        chat_id: "123456789",
        async run(tg, host) {
            await tg.sendText("/start");
            const open = await tg.click("📱");
            const token = host.env("BROWSERLESS_TOKEN");

            const go = await openWebAppInBrowserless<{
                reconnect: { browserQLEndpoint: string };
            }>(open, {
                tg,
                token,
                operationName: "Go",
                query: `
          mutation Go($url: String!) {
            goto(url: $url, waitUntil: networkIdle) { status }
            reconnect(timeout: 30000) { browserQLEndpoint }
          }
        `,
            });

            const scrape = await browserless<{ text: { text: string } }>({
                token,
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

- `token`: Browserless API token. Falls back to `BROWSERLESS_TOKEN` env var when omitted.
- `query`: GraphQL / BQL query or mutation string.
- `operationName` (or `operation_name`): Optional GraphQL operation name.
- `url`: Endpoint URL. Defaults to `https://production-sfo.browserless.io/stealth/bql?humanlike=true`.
- `variables`: Optional GraphQL variables object.
- `tg`: Optional `tg` host handle; when provided, string values in `variables` are resolved through `tg.resolveMiniApp(...)`.
- `timeoutMs`: Request timeout in milliseconds (defaults to `180000`).
