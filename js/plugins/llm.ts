import type { ClickResult, SentDice, SentMessage, TelegramChat } from "../native.ts";
import { createJev, type BoundJevFn, type JevClickResult, type JevConfig, type JevFn } from "./jev.ts";

const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DICE_EMOTICONS = ["🎲", "🏀", "🎯", "⚽", "🎳", "🎰"];

export type LlmTg = Pick<TelegramChat, "sendText" | "sendDice" | "click" | "waitInlineKeyboard" | "clickButton">;

export interface LlmConfig {
  /** OpenAI-compatible API key (required). */
  apiKey: string;
  /** Model identifier (required). */
  model: string;
  /** Endpoint base URL (defaults to `"https://api.openai.com/v1"`). */
  baseUrl?: string;
  /** Optional JEV instance or config used when LLM selects a JEV-assisted click. */
  jev?: JevFn | BoundJevFn | JevConfig;
}

export interface LlmActionOptions {
  prompt: string;
  /** Optional per-call JEV override. */
  jev?: JevFn | BoundJevFn | JevConfig;
}

export type LlmActionResult = SentMessage | SentDice | ClickResult | JevClickResult;

export interface BoundLlmFn {
  (promptOrOptions: string | LlmActionOptions): Promise<LlmActionResult>;
  readonly baseUrl: string;
  readonly model: string;
}

export interface LlmFn {
  (tg: LlmTg, promptOrOptions: string | LlmActionOptions): Promise<LlmActionResult>;
  readonly baseUrl: string;
  readonly model: string;
  bind(tg: LlmTg): BoundLlmFn;
}

function isUnboundJev(fn: JevFn | BoundJevFn): fn is JevFn {
  return Object.hasOwn(fn, "bind");
}

function resolveJevRunner(jevInput: JevFn | BoundJevFn | JevConfig | undefined, tg: LlmTg): BoundJevFn | undefined {
  if (!jevInput) {
    return undefined;
  }
  if (typeof jevInput === "function") {
    return isUnboundJev(jevInput) ? jevInput.bind(tg) : jevInput;
  }
  return createJev({ ...jevInput, tg });
}

/**
 * Creates a callable OpenAI-compatible LLM action lambda instance.
 * When `tg` is passed in config, returns a `BoundLlmFn` that no longer requires `tg` per call.
 */
export function createLlm(config: LlmConfig & { tg: LlmTg }): BoundLlmFn;
export function createLlm(config: LlmConfig): LlmFn;
export function createLlm(config: LlmConfig & { tg?: LlmTg }): BoundLlmFn | LlmFn {
  if (!config || typeof config !== "object") {
    throw new Error("createLlm(config) requires a config object");
  }

  const apiKey = config.apiKey?.trim();
  if (!apiKey) {
    throw new Error("apiKey is required in createLlm({ apiKey, model })");
  }

  const model = config.model?.trim();
  if (!model) {
    throw new Error("model is required in createLlm({ apiKey, model })");
  }

  const baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const defaultJev = config.jev && typeof config.jev === "object" ? createJev(config.jev) : config.jev;

  const executeLlmAction = async (tg: LlmTg, promptOrOptions: string | LlmActionOptions): Promise<LlmActionResult> => {
    const options = typeof promptOrOptions === "string" ? { prompt: promptOrOptions } : promptOrOptions;

    const prompt = options?.prompt;
    if (!prompt || !prompt.trim()) {
      throw new Error("llm prompt cannot be empty");
    }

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
    const rawArgs = payload?.choices?.[0]?.message?.tool_calls?.[0]?.function?.arguments;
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
          throw new Error("task_action.options.text is required for text action");
        }
        return await tg.sendText(actionOpts.text);
      case "dice":
        if (typeof actionOpts.dice !== "string") {
          throw new Error("task_action.options.dice is required for dice action");
        }
        return await tg.sendDice(actionOpts.dice);
      case "click":
        if (actionOpts.jev) {
          const jevRunner = resolveJevRunner(options.jev ?? defaultJev, tg);
          if (!jevRunner) {
            throw new Error("jev configuration is required in createLlm({ jev }) for jev click actions");
          }
          return await jevRunner({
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
  };

  if (config.tg) {
    const boundTg = config.tg;
    return Object.assign((promptOrOptions: string | LlmActionOptions) => executeLlmAction(boundTg, promptOrOptions), {
      baseUrl,
      model,
    });
  }

  return Object.assign(
    (tg: LlmTg, promptOrOptions: string | LlmActionOptions) => executeLlmAction(tg, promptOrOptions),
    {
      baseUrl,
      model,
      bind: (tg: LlmTg): BoundLlmFn =>
        createLlm({
          apiKey,
          model,
          baseUrl,
          jev: defaultJev,
          tg,
        }),
    },
  );
}

export default createLlm;
