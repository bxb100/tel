import { env } from "../host.ts";
import type { ClickResult, TelegramChat } from "../native.ts";

const DEFAULT_BASE_URL = "https://api.typesafe.ai/v1/systemone";
const DEFAULT_MODEL = "jev-latest";
const DEFAULT_CHOICE_PATH = "/answers/choice/choice";

export interface JevClickOptions {
  instructions?: string;
  key?: string;
  apiKey?: string;
  api_key?: string;
  baseUrl?: string;
  base_url?: string;
  model?: string;
  choice?: string;
  timeoutMs?: number;
}

export interface JevClickResult extends ClickResult {
  choice: string;
  buttonText: string;
}

export function resolveJsonPath(obj: unknown, path: string): string {
  const trimmed = path.trim();
  if (!trimmed) {
    throw new Error("choice JSON path cannot be empty");
  }

  let segments: Array<string | number>;
  if (trimmed.startsWith("/")) {
    segments = trimmed
      .slice(1)
      .split("/")
      .map((seg) => seg.replace(/~1/g, "/").replace(/~0/g, "~"));
  } else {
    const normalized = trimmed.replace(/^\$\.?/, "");
    segments = [];
    for (const part of normalized.split(".")) {
      for (const match of part.matchAll(/([^\[\]]+)|\[(\d+)\]/g)) {
        segments.push(match[1] !== undefined ? match[1] : Number(match[2]));
      }
    }
  }

  let cur: unknown = obj;
  for (const seg of segments) {
    if (cur == null || typeof cur !== "object" || !(seg in cur)) {
      throw new Error(
        `choice JSON path \`${path}\` did not resolve at \`${seg}\``,
      );
    }
    cur = (cur as Record<string | number, unknown>)[seg];
  }

  if (typeof cur === "string") return cur;
  if (typeof cur === "number") return String(cur);
  throw new Error(
    `choice JSON path \`${path}\` resolved to a non-scalar value`,
  );
}

export async function jevClick(
  tg: Pick<TelegramChat, "waitInlineKeyboard" | "clickButton">,
  options: JevClickOptions = {},
): Promise<JevClickResult> {
  const apiKey =
    options.apiKey ??
    options.api_key ??
    env("TYPESAFE_API_KEY") ??
    env("JEV_API_KEY");
  if (!apiKey) {
    throw new Error("TYPESAFE_API_KEY or JEV_API_KEY is required for jevClick");
  }

  const baseUrl =
    options.baseUrl ??
    options.base_url ??
    env("TYPESAFE_BASE_URL") ??
    env("JEV_BASE_URL") ??
    DEFAULT_BASE_URL;
  const model =
    options.model ??
    env("TYPESAFE_MODEL") ??
    env("JEV_MODEL") ??
    DEFAULT_MODEL;
  const choicePath = options.choice ?? DEFAULT_CHOICE_PATH;
  const instructions =
    options.instructions ??
    options.key ??
    "Select the appropriate button to click";

  const keyboard = await tg.waitInlineKeyboard({
    timeoutMs: options.timeoutMs,
  });

  const state =
    keyboard.text && keyboard.text.trim().length > 0
      ? keyboard.text
      : instructions;

  const criteria: Record<string, string> = {};
  for (const btn of keyboard.buttons) {
    criteria[btn.text] = btn.text;
  }

  const body = {
    model,
    state,
    questions: {
      choice: {
        type: "choice",
        instructions,
        criteria,
      },
    },
  };

  console.debug(
    `requesting System One API: base_url=${baseUrl} model=${model}`,
  );

  const response = await fetch(baseUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  const payload = await response.text();
  console.debug(
    `System One API response: status=${response.status} payload=${payload}`,
  );

  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch (err) {
    throw new Error(`failed to parse System One API response JSON: ${err}`);
  }

  const choice = resolveJsonPath(json, choicePath);
  const matched =
    keyboard.buttons.find((b) => b.text === choice) ??
    keyboard.buttons.find(
      (b) => b.text.startsWith(choice) || choice.startsWith(b.text),
    ) ??
    keyboard.buttons.find(
      (b) => b.text.includes(choice) || choice.includes(b.text),
    );

  if (!matched) {
    throw new Error(
      `System One chose \`${choice}\`, but no matching button was found`,
    );
  }

  console.info(
    `System One selected choice \`${choice}\`, clicking button \`${matched.text}\``,
  );

  const outcome = await tg.clickButton(keyboard.messageId, matched.index);
  return { ...outcome, choice, buttonText: matched.text };
}

export default jevClick;
