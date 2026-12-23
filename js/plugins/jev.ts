import type { ClickResult, TelegramChat } from "../native.ts";

const DEFAULT_BASE_URL = "https://api.typesafe.ai/v1/systemone";
const DEFAULT_MODEL = "jev-latest";
const DEFAULT_CHOICE_PATH = "/answers/choice/choice";

export type JevTg = Pick<TelegramChat, "waitInlineKeyboard" | "clickButton">;

export interface JevConfig {
  /** System One / JEV API key (required). */
  apiKey: string;
  /** Endpoint URL (defaults to `"https://api.typesafe.ai/v1/systemone"`). */
  baseUrl?: string;
  /** Model identifier (defaults to `"jev-latest"`). */
  model?: string;
  /** Default JSON Pointer or dotted path (defaults to `"/answers/choice/choice"`). */
  choice?: string;
  /** Default wait timeout for inline keyboard in milliseconds. */
  timeoutMs?: number;
}

export interface JevClickOptions {
  instructions?: string;
  key?: string;
  choice?: string;
  timeoutMs?: number;
}

export interface JevClickResult extends ClickResult {
  choice: string;
  buttonText: string;
}

export interface BoundJevFn {
  (options?: JevClickOptions): Promise<JevClickResult>;
  readonly baseUrl: string;
  readonly model: string;
}

export interface JevFn {
  (tg: JevTg, options?: JevClickOptions): Promise<JevClickResult>;
  readonly baseUrl: string;
  readonly model: string;
  bind(tg: JevTg): BoundJevFn;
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
      for (const match of part.matchAll(/([^[\]]+)|\[(\d+)\]/g)) {
        segments.push(match[1] !== undefined ? match[1] : Number(match[2]));
      }
    }
  }

  let cur: unknown = obj;
  for (const seg of segments) {
    if (cur == null || typeof cur !== "object" || !(seg in cur)) {
      throw new Error(`choice JSON path \`${path}\` did not resolve at \`${seg}\``);
    }
    cur = (cur as Record<string | number, unknown>)[seg];
  }

  if (typeof cur === "string") return cur;
  if (typeof cur === "number") return String(cur);
  throw new Error(`choice JSON path \`${path}\` resolved to a non-scalar value`);
}

/**
 * Creates a callable System One / JEV lambda instance.
 * When `tg` is passed in config, returns a `BoundJevFn` that no longer requires `tg` per call.
 */
export function createJev(config: JevConfig & { tg: JevTg }): BoundJevFn;
export function createJev(config: JevConfig): JevFn;
export function createJev(config: JevConfig & { tg?: JevTg }): BoundJevFn | JevFn {
  if (!config || typeof config !== "object") {
    throw new Error("createJev(config) requires a config object");
  }

  const apiKey = config.apiKey?.trim();
  if (!apiKey) {
    throw new Error("apiKey is required in createJev({ apiKey })");
  }

  const baseUrl = config.baseUrl || DEFAULT_BASE_URL;
  const model = config.model || DEFAULT_MODEL;
  const defaultChoice = config.choice ?? DEFAULT_CHOICE_PATH;
  const defaultTimeoutMs = config.timeoutMs;

  const executeJevClick = async (tg: JevTg, options: JevClickOptions = {}): Promise<JevClickResult> => {
    const choicePath = options.choice ?? defaultChoice;
    const instructions = options.instructions ?? options.key ?? "Select the appropriate button to click";
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;

    const keyboard = await tg.waitInlineKeyboard({
      timeoutMs,
    });

    const state = keyboard.text && keyboard.text.trim().length > 0 ? keyboard.text : instructions;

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

    console.debug(`requesting System One API: base_url=${baseUrl} model=${model}`);

    const response = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });

    const payload = await response.text();
    console.debug(`System One API response: status=${response.status} payload=${payload}`);

    let json: unknown;
    try {
      json = JSON.parse(payload);
    } catch (err) {
      throw new Error(`failed to parse System One API response JSON: ${String(err)}`);
    }

    const choice = resolveJsonPath(json, choicePath);
    const matched =
      keyboard.buttons.find((b) => b.text === choice) ??
      keyboard.buttons.find((b) => b.text.startsWith(choice) || choice.startsWith(b.text)) ??
      keyboard.buttons.find((b) => b.text.includes(choice) || choice.includes(b.text));

    if (!matched) {
      throw new Error(`System One chose \`${choice}\`, but no matching button was found`);
    }

    console.info(`System One selected choice \`${choice}\`, clicking button \`${matched.text}\``);

    const outcome = await tg.clickButton(keyboard.messageId, matched.index);
    return { ...outcome, choice, buttonText: matched.text };
  };

  if (config.tg) {
    const boundTg = config.tg;
    return Object.assign((options?: JevClickOptions) => executeJevClick(boundTg, options), {
      baseUrl,
      model,
    });
  }

  return Object.assign((tg: JevTg, options?: JevClickOptions) => executeJevClick(tg, options), {
    baseUrl,
    model,
    bind: (tg: JevTg): BoundJevFn => createJev({ ...config, tg }),
  });
}

export default createJev;
