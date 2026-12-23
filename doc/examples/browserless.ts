// Dynamic webpage automation: Inline WebView / MiniApp button + Browserless BQL
// session reuse (`reconnect`) with automatic `queryId` keep-alive.

import { Operator } from "tel";

const op = Operator.from({
  session_path: "session.sqlite",
  browserless: {
    token: "YOUR_BROWSERLESS_TOKEN",
  },
});

await op.run([
  {
    name: "inline_webview_browserless",
    chat_id: "123456789",
    chat_name: "@example_bot",
    delay: 30,
    async run(tg, host) {
      await tg.sendText("/start");

      // Clicking an InlineButtonType::WebView calls `messages.requestWebView`
      // and returns `{ kind: "webview", value: "<signed URL with #tgWebAppData=...>", queryId }`.
      const btn = await tg.click("📱");

      // Opens the signed WebApp URL in Browserless, automatically resolving
      // Direct Link MiniApps (`t.me/<bot>/<app>`) and keeping `queryId` alive.
      const page = await host.browserless.openWebApp<{
        goto: { status: number };
        reconnect: { browserQLEndpoint: string };
      }>(btn, {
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
      const scrape = await host.browserless<{ text: { text: string } }>({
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
]);
