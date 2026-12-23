import { describe, expect, test } from "bun:test";
import { appendToken, browserless } from "tel";
import { jevClick, resolveJsonPath } from "tel/jev.ts";
import { llmAction } from "tel/llm.ts";
import {
  createWebAppClient,
  openWebAppInBrowserless,
  parseWebAppUrl,
  WEBVIEW_BRIDGE_INIT_SCRIPT,
  withWebViewKeepAlive,
} from "tel";

describe("tel/browserless plugin", () => {
  test("appends token without clobbering existing query params", () => {
    const built = appendToken("https://production-sfo.browserless.io/stealth/bql?humanlike=true", "tok &1");
    const parsed = new URL(built);
    expect(parsed.searchParams.get("humanlike")).toBe("true");
    expect(parsed.searchParams.get("token")).toBe("tok &1");
  });

  test("sends BQL mutation, resolves MiniApp vars, and returns data", async () => {
    let seenUrl = "";
    let seenBody = "";
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        seenUrl = req.url;
        seenBody = await req.text();
        return Response.json({ data: { text: { text: "123456" } } });
      },
    });

    try {
      const data = await browserless<{ text: { text: string } }>({
        token: "my tok",
        url: `http://127.0.0.1:${server.port}/bql?humanlike=true`,
        operationName: "Scrape",
        tg: {
          async resolveMiniApp(url) {
            return `${url}?resolved=1`;
          },
        },
        variables: { url: "https://t.me/bot/app" },
        query: "mutation Scrape($url: String!) { text { text } }",
      });

      expect(data.text.text).toBe("123456");
      const parsedUrl = new URL(seenUrl);
      expect(parsedUrl.searchParams.get("token")).toBe("my tok");
      expect(JSON.parse(seenBody)).toEqual({
        query: "mutation Scrape($url: String!) { text { text } }",
        operationName: "Scrape",
        variables: { url: "https://t.me/bot/app?resolved=1" },
      });
    } finally {
      await server.stop(true);
    }
  });

  test("throws on GraphQL errors", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return Response.json({ errors: [{ message: "session expired" }] });
      },
    });

    try {
      await expect(
        browserless({
          token: "tok",
          url: `http://127.0.0.1:${server.port}/bql`,
          query: "mutation S { status }",
        }),
      ).rejects.toThrow(/session expired/);
    } finally {
      await server.stop(true);
    }
  });
});

describe("tel/jev plugin", () => {
  test("resolves JSON Pointer and dotted paths", () => {
    const payload = {
      result: { answers: [{ choice: "Option A" }] },
    };
    expect(resolveJsonPath(payload, "/result/answers/0/choice")).toBe("Option A");
    expect(resolveJsonPath(payload, "result.answers[0].choice")).toBe("Option A");
    expect(resolveJsonPath(payload, "$.result.answers[0].choice")).toBe("Option A");
  });

  test("selects and clicks matching inline keyboard button", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return Response.json({
          answers: { choice: { choice: "Option B" } },
        });
      },
    });

    const clicked: Array<[number, number]> = [];
    try {
      const res = await jevClick(
        {
          async waitInlineKeyboard() {
            return {
              messageId: 42,
              text: "Choose one",
              buttons: [
                { index: 0, text: "Option A", kind: "callback" },
                {
                  index: 1,
                  text: "Option B",
                  kind: "url",
                  url: "https://example.com",
                },
              ],
            };
          },
          async clickButton(msgId, index) {
            clicked.push([msgId, index]);
            return { kind: "url", value: "https://example.com" };
          },
        },
        {
          apiKey: "k",
          baseUrl: `http://127.0.0.1:${server.port}`,
          instructions: "pick B",
        },
      );

      expect(res).toEqual({
        kind: "url",
        value: "https://example.com",
        choice: "Option B",
        buttonText: "Option B",
      });
      expect(clicked).toEqual([[42, 1]]);
    } finally {
      await server.stop(true);
    }
  });
});

describe("tel/llm plugin", () => {
  test("dispatches OpenAI tool call to tg.sendText", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return Response.json({
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    function: {
                      arguments: JSON.stringify({
                        action_type: "text",
                        options: { text: "hello from llm" },
                      }),
                    },
                  },
                ],
              },
            },
          ],
        });
      },
    });

    const sent: string[] = [];
    try {
      const res = await llmAction(
        {
          async sendText(text) {
            sent.push(text);
            return { id: 7, text };
          },
          async sendDice() {
            throw new Error("unexpected");
          },
          async click() {
            throw new Error("unexpected");
          },
          async waitInlineKeyboard() {
            throw new Error("unexpected");
          },
          async clickButton() {
            throw new Error("unexpected");
          },
        },
        {
          prompt: "say hi",
          apiKey: "sk-test",
          model: "gpt-test",
          baseUrl: `http://127.0.0.1:${server.port}`,
        },
      );

      expect(res).toEqual({ id: 7, text: "hello from llm" });
      expect(sent).toEqual(["hello from llm"]);
    } finally {
      await server.stop(true);
    }
  });
});

describe("tel/webview plugin", () => {
  const sampleInitData =
    "query_id=AAHdF6IQAAAAAN0XohDhrOrc&user=%7B%22id%22%3A123456%2C%22first_name%22%3A%22Alice%22%2C%22username%22%3A%22alice%22%7D&auth_date=1700000000&hash=abcdef123456";
  const sampleSignedUrl = `https://app.example.com/checkin#tgWebAppData=${encodeURIComponent(sampleInitData)}&tgWebAppVersion=7.10&tgWebAppPlatform=android&tgWebAppThemeParams=%7B%22bg_color%22%3A%22%23ffffff%22%7D`;

  test("parseWebAppUrl extracts initData, user, platform, and queryId", () => {
    const parsed = parseWebAppUrl({
      kind: "webview",
      value: sampleSignedUrl,
      queryId: "9007199254740995",
    });

    expect(parsed.baseUrl).toBe("https://app.example.com/checkin");
    expect(parsed.origin).toBe("https://app.example.com");
    expect(parsed.initData).toBe(sampleInitData);
    expect(parsed.queryId).toBe("9007199254740995");
    expect(parsed.user).toEqual({
      id: 123456,
      first_name: "Alice",
      username: "alice",
    });
    expect(parsed.version).toBe("7.10");
    expect(parsed.platform).toBe("android");
    expect(parsed.themeParams).toEqual({ bg_color: "#ffffff" });

    expect(() => parseWebAppUrl({ kind: "answer", value: "ok" })).toThrow(/expected a WebView or URL result/);
  });

  test("Mode 1: createWebAppClient sends authenticated API requests directly", async () => {
    let seenAuth = "";
    let seenPath = "";
    let seenOrigin = "";
    let seenReferer = "";
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        seenAuth = req.headers.get("authorization") ?? "";
        seenOrigin = req.headers.get("origin") ?? "";
        seenReferer = req.headers.get("referer") ?? "";
        seenPath = new URL(req.url).pathname;
        return Response.json({ checkedIn: true, points: 50 });
      },
    });

    try {
      const signed = `http://127.0.0.1:${server.port}/app#tgWebAppData=${encodeURIComponent(sampleInitData)}`;
      const api = createWebAppClient(signed);
      expect(api.user?.id).toBe(123456);

      const res = await api.json<{ checkedIn: boolean; points: number }>("/api/checkin", {
        method: "POST",
        body: JSON.stringify({ daily: true }),
      });
      expect(res).toEqual({ checkedIn: true, points: 50 });
      expect(seenPath).toBe("/api/checkin");
      expect(seenAuth).toBe(`tma ${sampleInitData}`);
      expect(seenOrigin).toBe(`http://127.0.0.1:${server.port}`);
      expect(seenReferer).toBe(`http://127.0.0.1:${server.port}/app`);
    } finally {
      await server.stop(true);
    }
  });

  test("Mode 1: createWebAppClient persists same-origin cookies and supports json body", async () => {
    const requests: Array<{
      path: string;
      origin: string | null;
      referer: string | null;
      auth: string | null;
      cookie: string | null;
      contentType: string | null;
      body: string;
    }> = [];

    const appServer = Bun.serve({
      port: 0,
      async fetch(req) {
        const path = new URL(req.url).pathname;
        const body = await req.text();
        requests.push({
          path,
          origin: req.headers.get("origin"),
          referer: req.headers.get("referer"),
          auth: req.headers.get("authorization"),
          cookie: req.headers.get("cookie"),
          contentType: req.headers.get("content-type"),
          body,
        });

        if (path === "/api/auth/telegram") {
          return Response.json(
            { ok: true },
            {
              headers: {
                "Set-Cookie": "sid=session_1; Path=/; HttpOnly",
              },
            },
          );
        }
        if (path === "/api/auth/logout") {
          return new Response(null, {
            status: 204,
            headers: {
              "Set-Cookie": "sid=; Max-Age=0; Path=/",
            },
          });
        }
        return Response.json({ ok: true });
      },
    });

    let crossOriginCookie: string | null = null;
    let crossOriginAuth: string | null = null;
    let crossOriginHeader: string | null = null;
    let crossOriginReferer: string | null = null;
    const otherServer = Bun.serve({
      port: 0,
      fetch(req) {
        crossOriginCookie = req.headers.get("cookie");
        crossOriginAuth = req.headers.get("authorization");
        crossOriginHeader = req.headers.get("origin");
        crossOriginReferer = req.headers.get("referer");
        return Response.json({ ok: true });
      },
    });

    try {
      const signed = `http://127.0.0.1:${appServer.port}/miniapp#tgWebAppData=${encodeURIComponent(sampleInitData)}`;
      const api = createWebAppClient(signed, { authHeader: "" });

      await api.json("/api/auth/telegram", {
        method: "POST",
        json: { initData: api.initData },
      });

      await api.json("/api/user/checkin", {
        method: "POST",
        json: {},
      });

      // Same-origin URLSearchParams body should keep its native Content-Type
      const formRes = await api.json<{ ok: boolean }>("/api/user/form", {
        method: "POST",
        body: new URLSearchParams({ a: "1" }),
      });
      expect(formRes).toEqual({ ok: true });

      const crossRes = await api.fetch(`http://127.0.0.1:${otherServer.port}/ping`);
      expect(crossRes.ok).toBe(true);
      expect(crossOriginCookie).toBeNull();
      expect(crossOriginAuth).toBeNull();
      expect(crossOriginHeader).toBeNull();
      expect(crossOriginReferer).toBeNull();

      // Default authHeader client must also NOT leak Authorization on cross-origin requests
      const authApi = createWebAppClient(signed);
      await authApi.fetch(`http://127.0.0.1:${otherServer.port}/ping-auth`);
      expect(crossOriginAuth).toBeNull();
      expect(crossOriginHeader).toBeNull();
      expect(crossOriginReferer).toBeNull();

      const logoutRes = await api.json<undefined>("/api/auth/logout", { method: "POST" });
      expect(logoutRes).toBeUndefined();
      await api.json("/api/user/checkin", { method: "POST", json: {} });

      expect(requests[0]).toEqual({
        path: "/api/auth/telegram",
        origin: `http://127.0.0.1:${appServer.port}`,
        referer: `http://127.0.0.1:${appServer.port}/miniapp`,
        auth: null,
        cookie: null,
        contentType: "application/json",
        body: JSON.stringify({ initData: sampleInitData }),
      });
      expect(requests[1]?.cookie).toBe("sid=session_1");
      expect(requests[1]?.body).toBe("{}");
      expect(requests[2]?.contentType).toContain("application/x-www-form-urlencoded");
      expect(requests[4]?.cookie).toBeNull();
    } finally {
      await appServer.stop(true);
      await otherServer.stop(true);
    }
  });

  test("Mode 2: openWebAppInBrowserless injects URL and keeps queryId alive", async () => {
    let seenBody = "";
    const prolonged: string[] = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        seenBody = await req.text();
        await Bun.sleep(60);
        return Response.json({ data: { goto: { status: 200 } } });
      },
    });

    try {
      const data = await openWebAppInBrowserless<{ goto: { status: number } }>(
        {
          kind: "webview",
          value: sampleSignedUrl,
          queryId: "123456789012345678",
        },
        {
          token: "tok",
          url: `http://127.0.0.1:${server.port}/bql`,
          operationName: "Checkin",
          query: "mutation Checkin($url: String!) { goto(url: $url) { status } }",
          keepAlive: { intervalMs: 20 },
          tg: {
            async resolveMiniApp(url) {
              return url;
            },
            async prolongWebView(queryId) {
              prolonged.push(queryId);
              return true;
            },
          },
        },
      );

      expect(data.goto.status).toBe(200);
      expect(JSON.parse(seenBody).variables.url).toBe(sampleSignedUrl);
      expect(prolonged.length).toBeGreaterThanOrEqual(1);
      expect(prolonged[0]).toBe("123456789012345678");
    } finally {
      await server.stop(true);
    }
  });

  test("withWebViewKeepAlive is a no-op without queryId and exposes bridge script", async () => {
    let called = false;
    const val = await withWebViewKeepAlive(
      {
        async prolongWebView() {
          called = true;
          return true;
        },
      },
      undefined,
      async () => "done",
    );
    expect(val).toBe("done");
    expect(called).toBe(false);
    expect(WEBVIEW_BRIDGE_INIT_SCRIPT).toContain("TelegramWebviewProxy");
  });
});
