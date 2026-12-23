// OpenAI-compatible LLM tool calling for dynamic Telegram action selection.

import { Operator } from "tel";

const op = Operator.from({
  session_path: "session.sqlite",
  llm: {
    apiKey: "YOUR_OPENAI_API_KEY",
    model: "gpt-4o-mini",
  },
});

await op.run([
  {
    name: "llm_action_example",
    chat_id: "987654321",
    chat_name: "@another_bot",
    async run(_tg, host) {
      await host.llm("Send a dice emoji to start the game");
    },
  },
]);
