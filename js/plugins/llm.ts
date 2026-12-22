import { env } from "../host.ts";
import type {
  ClickResult,
  SentDice,
  SentMessage,
  TelegramChat,
} from "../native.ts";
import { jevClick, type JevClickResult } from "./jev.ts";

const DICE_EMOTICONS = ["🎲", "🏀", "🎯", "⚽", "🎳", "🎰"];

export interface LlmActionOptions {
  prompt: string;
  apiKey?: string;
  api_key?: string;
  model?: string;
  baseUrl?: string;
  base_url?: string;
}

export type LlmActionResult =
  | SentMessage
  | SentDice
  | ClickResult
  | JevClickResult;

export async function llmAction(
  tg: Pick<
    TelegramChat,
    "sendText" | "sendDice" | "click" | "waitInlineKeyboard" | "clickButton"
  >,
  promptOrOptions: string | LlmActionOptions,
): Promise<LlmActionResult> {
  const options =
    typeof promptOrOptions === "string"
      ? { prompt: promptOrOptions }
      : promptOrOptions;

  const prompt = options?.prompt;
  if (!prompt || !prompt.trim()) {
    throw new Error("llm prompt cannot be empty");
  }

  const apiKey = options.apiKey ?? options.api_key ?? env("OPENAI_API_KEY");
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is required for llmAction");
  }

  const model = options.model ?? env("OPENAI_MODEL");
  if (!model) {
    throw new Error("OPENAI_MODEL is required for llmAction");
  }

  const baseUrl = (
    options.baseUrl ??
    options.base_url ??
    env("OPENAI_BASE_URL") ??
    "https://api.openai.com/v1"
  ).replace(/\/+$/, "");

  const url = `${baseUrl}/chat/completions`;
  const body = {
    model,
    messages: [
      {
        role: "system",
        content:
          "Choose exactly one Telegram task action. Call task_action with action_type and options. Do not answer with text content.",
      },
      { role: "user", content: prompt },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "task_action",
          description: "Select the next Telegram action to execute.",
          parameters: {
            type: "object",
            properties: {
              action_type: {
                type: "string",
                enum: ["text", "dice", "click"],
              },
              options: {
                type: "object",
                properties: {
                  text: { type: "string" },
                  dice: { type: "string", enum: DICE_EMOTICONS },
                  key: { type: "string" },
                  jev: { type: "boolean" },
                  choice: { type: "string" },
                },
                additionalProperties: true,
              },
            },
            required: ["action_type", "options"],
            additionalProperties: false,
          },
        },
      },
    ],
    tool_choice: {
      type: "function",
      function: { name: "task_action" },
    },
  };

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  const payloadText = await response.text();
  if (!response.ok) {
    throw new Error(`llm endpoint returned ${response.status}: ${payloadText}`);
  }

  const payload = JSON.parse(payloadText) as {
    choices?: Array<{
      message?: {
        tool_calls?: Array<{
          function?: { arguments?: string };
        }>;
      };
    }>;
  };
  const rawArgs =
    payload?.choices?.[0]?.message?.tool_calls?.[0]?.function?.arguments;
  if (typeof rawArgs !== "string") {
    throw new Error("llm response did not include task_action tool arguments");
  }

  const args = JSON.parse(rawArgs) as {
    action_type?: string;
    options?: {
      text?: string;
      dice?: string;
      key?: string;
      jev?: boolean;
      choice?: string;
    };
  };
  const actionType = args.action_type;
  const actionOpts = args.options ?? {};

  switch (actionType) {
    case "text":
      if (typeof actionOpts.text !== "string") {
        throw new Error(
          "task_action.options.text is required for text action",
        );
      }
      return await tg.sendText(actionOpts.text);
    case "dice":
      if (typeof actionOpts.dice !== "string") {
        throw new Error(
          "task_action.options.dice is required for dice action",
        );
      }
      return await tg.sendDice(actionOpts.dice);
    case "click":
      if (actionOpts.jev) {
        return await jevClick(tg, {
          instructions: actionOpts.key,
          choice: actionOpts.choice,
        });
      }
      if (typeof actionOpts.key !== "string" || !actionOpts.key.trim()) {
        throw new Error("task_action.options.key is required for click action");
      }
      return await tg.click(actionOpts.key);
    default:
      throw new Error(`unsupported llm action_type: ${actionType}`);
  }
}

export default llmAction;
