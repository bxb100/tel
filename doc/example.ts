// Example TypeScript task configuration for `tel` (executed directly with Bun).
//
// Built-in virtual modules (auto-resolved via Bun.plugin, no node_modules needed):
//   - "tel"             : defineTasks, types, host helpers, and all built-in plugins
//   - "tel/host"        : env, sleep, randomDelay, fetch, log
//   - "tel/browserless" : browserless(options)
//   - "tel/jev"         : jevClick(tg, options)
//   - "tel/llm"         : llmAction(tg, promptOrOptions)
//
// Remote TS/JS ESM imports are also supported:
//   import { myPlugin } from "https://example.com/my-plugin.ts";
//   import { helper } from "github:owner/repo/plugins/helper.ts@main";

import { defineTasks } from "tel";
import { browserless } from "tel/browserless";
import { jevClick } from "tel/jev";
import { llmAction } from "tel/llm";

export default defineTasks([
  {
    name: "example_browserless_session",
    chat_id: "123456789",
    chat_name: "@example_bot",
    // Optional cron trigger (5-field or 6-field UTC) and startup random delay (seconds)
    // cron: "0 0 9 * * *",
    delay: 30,
    async run(tg, host) {
      await tg.sendText("/start");

      // Click a URL button and resolve Telegram MiniApp links if needed.
      const btn = await tg.click("📱");
      const webUrl = await tg.resolveMiniApp(btn.value);

      const token = host.env("BROWSERLESS_TOKEN");

      // Open the page and request a `reconnect` endpoint to reuse the browser.
      const page = await browserless<{
        goto: { status: number };
        reconnect: { browserQLEndpoint: string };
      }>({
        token,
        operationName: "Go",
        variables: { url: webUrl },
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
