// Example TypeScript task configuration for `tel` (executed directly with Bun).
//
// Built-in virtual modules (auto-resolved via Bun.build, no node_modules needed):
//   - "tel"             : defineTasks, types, host helpers, and all built-in plugins
//   - "tel/host"        : env, sleep, randomDelay, fetch, log
//   - "tel/browserless" : browserless(options)
//   - "tel/jev"         : jevClick(tg, options)
//   - "tel/llm"         : llmAction(tg, promptOrOptions)
//   - "tel/webview"     : parseWebAppUrl, createWebAppClient, openWebAppInBrowserless, withWebViewKeepAlive
//
// Remote TS/JS ESM imports are also supported:
//   import { myPlugin } from "https://example.com/my-plugin.ts";
//   import { helper } from "github:owner/repo/plugins/helper.ts@main";

import { defineTasks } from "tel";
import { browserless } from "tel/browserless";
import { jevClick } from "tel/jev";
import { llmAction } from "tel/llm";
import { createWebAppClient, openWebAppInBrowserless } from "tel/webview";

export default defineTasks([
  {
    name: "example_inline_webview_browser",
    chat_id: "123456789",
    chat_name: "@example_bot",
    // Optional cron trigger (5-field or 6-field UTC) and startup random delay (seconds)
    // cron: "0 0 9 * * *",
    delay: 30,
    async run(tg, host) {
      await tg.sendText("/start");

      // Click an Inline WebView (or URL/MiniApp) button:
      // For InlineButtonType::WebView, Host calls `messages.requestWebView`
      // and returns `{ kind: "webview", value: "<signed URL with #tgWebAppData=...>", queryId }`.
      const btn = await tg.click("📱");
      const token = host.env("BROWSERLESS_TOKEN");

      // Mode 2 (Dynamic Browser): opens the signed WebApp URL in Browserless,
      // automatically resolving MiniApp links and keeping `queryId` alive.
      const page = await openWebAppInBrowserless<{
        goto: { status: number };
        reconnect: { browserQLEndpoint: string };
      }>(btn, {
        tg,
        token,
        operationName: "Go",
        query: `
          mutation Go($url: String!) {
            goto(url: $url, waitUntil: networkIdle) {
              status
            }
            reconnect(timeout: 30000) {
              browserQLEndpoint
            }
          }
        `,
      });

      // Reuse the same browser session via `url`.
      const scrape = await browserless<{ text: { text: string } }>({
        token,
        url: page.reconnect.browserQLEndpoint,
        operationName: "Scrape",
        query: `
          mutation Scrape {
            text(selector: ".verify-code") {
              text
            }
          }
        `,
      });

      await tg.sendText(`验证码是 ${scrape.text.text}`);
      await host.sleep(1000);
      await tg.sendText(`登录页状态: ${page.goto.status}`);
    },
  },
  {
    name: "example_inline_webview_direct_api",
    chat_id: "123456789",
    chat_name: "@webapp_bot",
    async run(tg) {
      await tg.sendText("/checkin");
      const webview = await tg.click("打开签到");

      // Mode 1 (Direct API): parse `#tgWebAppData` and call backend API directly (no browser needed).
      const api = createWebAppClient(webview, {
        authHeader: "Authorization",
        authScheme: "tma",
      });
      const result = await api.json<{ message: string }>("/api/checkin", {
        method: "POST",
      });
      console.info("Check-in response:", result.message);
    },
  },
  {
    name: "jev_choice_example",
    chat_id: "1122334455",
    chat_name: "@verify_bot",
    async run(tg) {
      await tg.sendText("/verify");
      // Uses System One API to select and click the matching inline button.
      await jevClick(tg, {
        instructions: "选择正确的验证按钮",
      });
    },
  },
  {
    name: "llm_example",
    chat_id: "987654321",
    chat_name: "@another_bot",
    async run(tg) {
      await llmAction(tg, "Send a dice emoji to start the game");
    },
  },
]);
