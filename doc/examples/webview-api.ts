// Direct WebApp backend API consumption (no headless browser needed):
// Parses `#tgWebAppData` (`initData`) from an Inline WebView or Direct Link MiniApp
// and authenticates directly against the WebApp HTTP API.

import { Operator } from "tel";
import { createWebAppClient } from "tel/webview";

const op = Operator.from({
  session_path: "session.sqlite",
});

await op.run([
  {
    name: "inline_webview_direct_api",
    chat_id: "123456789",
    chat_name: "@webapp_bot",
    async run(tg) {
      await tg.sendText("/checkin");
      const webview = await tg.click("打开签到");

      const api = createWebAppClient(webview, {
        authHeader: "Authorization",
        authScheme: "tma",
      });

      console.info("Authenticated as WebApp user:", api.user?.username ?? api.user?.id);

      const result = await api.json<{ message: string }>("/api/checkin", {
        method: "POST",
      });
      console.info("Check-in response:", result.message);
    },
  },
  {
    name: "miniapp_direct_api",
    chat_id: "123456789",
    chat_name: "@webapp_bot",
    async run(tg) {
      // Directly open a `https://t.me/<bot>/<short_name>` MiniApp without clicking a message button.
      const launch = await tg.openMiniApp("https://t.me/webapp_bot/checkin?startapp=daily");
      const api = createWebAppClient(launch);
      const status = await api.json<{ ok: boolean }>("/api/status");
      console.info("MiniApp status:", status);
    },
  },
  {
    name: "cookie_session_webview_api",
    chat_id: "123456789",
    chat_name: "@webapp_bot",
    async run(tg) {
      await tg.sendText("/start");
      const webview = await tg.click("🌐");

      // For backends that exchange `initData` for a session cookie and enforce `Origin`/`Referer`.
      const api = createWebAppClient(webview, { authHeader: "" });
      await api.json("/api/auth/telegram", {
        method: "POST",
        json: { initData: api.initData },
      });

      const result = await api.json<{ ok: boolean; message?: string }>("/api/user/checkin", {
        method: "POST",
        json: {},
      });
      console.info("Check-in response:", result);
    },
  },
]);
