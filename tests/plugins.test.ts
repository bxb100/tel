import { describe, expect, test } from "bun:test";
import { appendToken, browserless } from "../js/plugins/browserless.ts";
import { jevClick, resolveJsonPath } from "../js/plugins/jev.ts";
import { llmAction } from "../js/plugins/llm.ts";

describe("tel/browserless plugin", () => {
  test("appends token without clobbering existing query params", () => {
    const built = appendToken(
      "https://production-sfo.browserless.io/stealth/bql?humanlike=true",
      "tok &1",
    );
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
      server.stop(true);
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
      server.stop(true);
    }
  });
});

describe("tel/jev plugin", () => {
  test("resolves JSON Pointer and dotted paths", () => {
    const payload = {
      result: { answers: [{ choice: "Option A" }] },
    };
    expect(resolveJsonPath(payload, "/result/answers/0/choice")).toBe(
      "Option A",
    );
    expect(resolveJsonPath(payload, "result.answers[0].choice")).toBe(
      "Option A",
    );
    expect(resolveJsonPath(payload, "$.result.answers[0].choice")).toBe(
      "Option A",
    );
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
      server.stop(true);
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
      server.stop(true);
    }
  });
});
