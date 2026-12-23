import { describe, expect, test } from "bun:test";
import {
  appendToken,
  bindHost,
  createBrowserless,
  createHost,
  createWebAppClient,
  openWebAppInBrowserless,
  Operator,
  parseWebAppUrl,
  WEBVIEW_BRIDGE_INIT_SCRIPT,
  withWebViewKeepAlive,
} from "tel";
import { createJev, resolveJsonPath } from "tel/jev.ts";
import { createLlm } from "tel/llm.ts";

describe("tel/browserless plugin", () => {
  test("appends token without clobbering existing query params", () => {
    const built = appendToken("https://production-sfo.browserless.io/stealth/bql?humanlike=true", "tok &1");
    const parsed = new URL(built);
    expect(parsed.searchParams.get("humanlike")).toBe("true");
    expect(parsed.searchParams.get("token")).toBe("tok &1");
  });

  test("requires explicit token and ignores process.env.BROWSERLESS_TOKEN", () => {
    const prev = process.env.BROWSERLESS_TOKEN;
    process.env.BROWSERLESS_TOKEN = "env-should-be-ignored";
    try {
      expect(() => createBrowserless({ token: "" })).toThrow(/token is required/);
    } finally {
      if (prev === undefined) {
        delete process.env.BROWSERLESS_TOKEN;
      } else {
        process.env.BROWSERLESS_TOKEN = prev;
      }
    }
  });

  test("sends BQL mutation, resolves MiniApp vars, and supports bind(tg)", async () => {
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
      const bql = createBrowserless({
        token: "my tok",
        url: `http://127.0.0.1:${server.port}/bql?humanlike=true`,
      });
      const boundBql = bql.bind({
        async resolveMiniApp(url) {
          return `${url}?resolved=1`;
        },
        async prolongWebView() {
          return true;
        },
      });

      const data = await boundBql<{ text: { text: string } }>({
        operationName: "Scrape",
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
      const bql = createBrowserless({
        token: "tok",
        url: `http://127.0.0.1:${server.port}/bql`,
      });
      await expect(
        bql({
          query: "mutation S { status }",
        }),
      ).rejects.toThrow(/session expired/);
    } finally {
      await server.stop(true);
    }
  });
});

describe("tel/jev plugin", () => {
  test("requires explicit apiKey and ignores env vars", () => {
    const prevKey = process.env.JEV_API_KEY;
    const prevTypesafe = process.env.TYPESAFE_API_KEY;
    process.env.JEV_API_KEY = "ignored";
    process.env.TYPESAFE_API_KEY = "ignored";
    try {
      expect(() => createJev({ apiKey: "  " })).toThrow(/apiKey is required/);
    } finally {
      if (prevKey === undefined) delete process.env.JEV_API_KEY;
      else process.env.JEV_API_KEY = prevKey;
      if (prevTypesafe === undefined) delete process.env.TYPESAFE_API_KEY;
      else process.env.TYPESAFE_API_KEY = prevTypesafe;
    }
  });

  test("resolves JSON Pointer and dotted paths", () => {
    const payload = {
      result: { answers: [{ choice: "Option A" }] },
    };
    expect(resolveJsonPath(payload, "/result/answers/0/choice")).toBe("Option A");
    expect(resolveJsonPath(payload, "result.answers[0].choice")).toBe("Option A");
    expect(resolveJsonPath(payload, "$.result.answers[0].choice")).toBe("Option A");
  });

  test("supports both unbound createJev(cfg)(tg, opts) and bound createJev({ ...cfg, tg })(opts)", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return Response.json({
          answers: { choice: { choice: "Option B" } },
        });
      },
    });

    const clicked: Array<[number, number]> = [];
    const fakeTg = {
      async waitInlineKeyboard() {
        return {
          messageId: 42,
          text: "Choose one",
          buttons: [
            { index: 0, text: "Option A", kind: "callback" as const },
            {
              index: 1,
              text: "Option B",
              kind: "url" as const,
              url: "https://example.com",
            },
          ],
        };
      },
      async clickButton(msgId: number, index: number) {
        clicked.push([msgId, index]);
        return { kind: "url" as const, value: "https://example.com" };
      },
    };

    try {
      const jev = createJev({
        apiKey: "k",
        baseUrl: `http://127.0.0.1:${server.port}`,
      });
      const res1 = await jev(fakeTg, { instructions: "pick B" });

      const boundJev = createJev({
        apiKey: "k",
        baseUrl: `http://127.0.0.1:${server.port}`,
        tg: fakeTg,
      });
      const res2 = await boundJev({ instructions: "pick B" });

      expect(res1).toEqual({
        kind: "url",
        value: "https://example.com",
        choice: "Option B",
        buttonText: "Option B",
      });
      expect(res2).toEqual(res1);
      expect(clicked).toEqual([
        [42, 1],
        [42, 1],
      ]);
    } finally {
      await server.stop(true);
    }
  });
});

describe("tel/llm plugin", () => {
  test("requires explicit apiKey and model and ignores env vars", () => {
    const prevKey = process.env.OPENAI_API_KEY;
    const prevModel = process.env.OPENAI_MODEL;
    process.env.OPENAI_API_KEY = "ignored";
    process.env.OPENAI_MODEL = "ignored";
    try {
      expect(() => createLlm({ apiKey: "", model: "gpt-test" })).toThrow(/apiKey is required/);
      expect(() => createLlm({ apiKey: "sk-test", model: " " })).toThrow(/model is required/);
    } finally {
      if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevKey;
      if (prevModel === undefined) delete process.env.OPENAI_MODEL;
      else process.env.OPENAI_MODEL = prevModel;
    }
  });

  test("dispatches OpenAI tool call to tg.sendText and jev click", async () => {
    let callCount = 0;
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const pathname = new URL(req.url).pathname;
        if (pathname === "/jev") {
          return Response.json({ answers: { choice: { choice: "Confirm" } } });
        }
        callCount++;
        const toolArgs =
          callCount === 1
            ? { action_type: "text", options: { text: "hello from llm" } }
            : { action_type: "click", options: { jev: true, key: "confirm" } };
        return Response.json({
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    function: {
                      arguments: JSON.stringify(toolArgs),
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
    const clicked: Array<[number, number]> = [];
    const fakeTg = {
      async sendText(text: string) {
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
        return {
          messageId: 9,
          text: "Proceed?",
          buttons: [{ index: 0, text: "Confirm", kind: "callback" as const }],
        };
      },
      async clickButton(msgId: number, idx: number) {
        clicked.push([msgId, idx]);
        return { kind: "answer" as const, value: "confirmed" };
      },
    };

    try {
      const llm = createLlm({
        apiKey: "sk-test",
        model: "gpt-test",
        baseUrl: `http://127.0.0.1:${server.port}`,
        jev: {
          apiKey: "jev-key",
          baseUrl: `http://127.0.0.1:${server.port}/jev`,
        },
      });

      const res1 = await llm(fakeTg, "say hi");
      expect(res1).toEqual({ id: 7, text: "hello from llm" });
      expect(sent).toEqual(["hello from llm"]);

      const boundLlm = llm.bind(fakeTg);
      const res2 = await boundLlm("click confirm");
      expect(res2).toEqual({
        kind: "answer",
        value: "confirmed",
        choice: "Confirm",
        buttonText: "Confirm",
      });
      expect(clicked).toEqual([[9, 0]]);
    } finally {
      await server.stop(true);
    }
  });
});

describe("on-demand host instantiation and TypeScript narrowing", () => {
  test("createHost instantiates only configured plugins and enforces TS types", async () => {
    const emptyHost = createHost();
    expect("browserless" in emptyHost).toBe(false);
    expect("jev" in emptyHost).toBe(false);
    expect("llm" in emptyHost).toBe(false);

    // @ts-expect-error browserless was not configured
    const _noEmptyBql = emptyHost.browserless;
    // @ts-expect-error jev was not configured
    const _noEmptyJev = emptyHost.jev;
    // @ts-expect-error llm was not configured
    const _noEmptyLlm = emptyHost.llm;

    const bqlHost = createHost({ browserless: { token: "tok" } });
    expect("browserless" in bqlHost).toBe(true);
    expect("jev" in bqlHost).toBe(false);
    expect("llm" in bqlHost).toBe(false);
    expect(typeof bqlHost.browserless).toBe("function");
    expect(typeof bqlHost.browserless.openWebApp).toBe("function");

    // @ts-expect-error jev was not configured
    const _noBqlJev = bqlHost.jev;
    // @ts-expect-error llm was not configured
    const _noBqlLlm = bqlHost.llm;

    const fakeTg = {
      async resolveMiniApp(url: string) {
        return url;
      },
      async prolongWebView() {
        return true;
      },
      async waitInlineKeyboard() {
        return { messageId: 1, text: "hi", buttons: [] };
      },
      async clickButton() {
        return { kind: "answer" as const, value: "ok" };
      },
      async sendText(text: string) {
        return { id: 1, text };
      },
      async sendDice() {
        return { id: 1, emoticon: "🎲" };
      },
      async click() {
        return { kind: "answer" as const, value: "ok" };
      },
    } as never;

    const jevHost = bindHost(createHost({ jev: { apiKey: "k" } }), fakeTg);
    expect("jev" in jevHost).toBe(true);
    expect("browserless" in jevHost).toBe(false);
    expect(typeof jevHost.jev).toBe("function");
    // @ts-expect-error browserless was not configured
    const _noJevBql = jevHost.browserless;

    // Unknown plugin key is rejected at compile time
    // @ts-expect-error unknownPlugin is not a valid HostPluginConfig key
    createHost({ unknownPlugin: { key: "x" } });
  });

  test("Operator.from(config) requires session_path, exposes configured plugins, and narrows task host types", async () => {
    // @ts-expect-error session_path is required
    expect(() => Operator.from({})).toThrow(/session_path/);

    // @ts-expect-error unknownKey is not a valid OperatorConfig key
    Operator.from({ session_path: "s.sqlite", unknownKey: 1 });

    const jevOp = Operator.from({
      session_path: "session.sqlite",
      validateOnly: true,
      jev: { apiKey: "k" },
    });
    expect(jevOp).toBeInstanceOf(Operator);
    expect(jevOp.config.session_path).toBe("session.sqlite");
    expect("jev" in jevOp).toBe(true);
    expect("browserless" in jevOp).toBe(false);
    expect("llm" in jevOp).toBe(false);
    expect(typeof jevOp.jev).toBe("function");
    expect(typeof jevOp.host.jev).toBe("function");

    // @ts-expect-error browserless was not passed in config
    const _noOpBql = jevOp.browserless;
    // @ts-expect-error llm was not passed in config
    const _noOpLlm = jevOp.llm;

    const validatedJev = await jevOp.run([
      {
        name: "jev_only",
        chat_id: "1",
        async run(_tg, host) {
          void host.jev({ instructions: "pick" });
          // @ts-expect-error browserless was not passed in config
          const _noRunBql = host.browserless;
          // @ts-expect-error llm was not passed in config
          const _noRunLlm = host.llm;
        },
      },
    ]);
    expect(validatedJev).toHaveLength(1);

    const llmOp = Operator.from({
      session_path: "session.sqlite",
      validateOnly: true,
      llm: { apiKey: "sk", model: "gpt-4o-mini" },
    });
    expect(llmOp).toBeInstanceOf(Operator);
    expect("llm" in llmOp.host).toBe(true);
    expect("browserless" in llmOp.host).toBe(false);
    // @ts-expect-error browserless was not configured on Operator
    const _noLlmOpBql = llmOp.host.browserless;

    const validatedLlm = await llmOp.run([
      {
        name: "llm_only",
        chat_id: "2",
        async run(_tg, host) {
          void host.llm("hello");
          // @ts-expect-error jev was not configured on Operator
          const _noLlmOpJev = host.jev;
        },
      },
    ]);
    expect(validatedLlm).toHaveLength(1);

    expect(() =>
      Operator.from({
        session_path: "session.sqlite",
        browserless: { token: "" },
      }),
    ).toThrow(/token is required/);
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

  test("Mode 2: openWebAppInBrowserless and browserless.openWebApp keep queryId alive", async () => {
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
      const bql = createBrowserless({
        token: "tok",
        url: `http://127.0.0.1:${server.port}/bql`,
      });
      const data = await openWebAppInBrowserless<{ goto: { status: number } }>(
        {
          kind: "webview",
          value: sampleSignedUrl,
          queryId: "123456789012345678",
        },
        {
          browserless: bql,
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
