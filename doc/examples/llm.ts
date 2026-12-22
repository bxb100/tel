// OpenAI-compatible LLM tool calling for dynamic Telegram action selection.
// Reads `OPENAI_API_KEY`, `OPENAI_MODEL`, and optional `OPENAI_BASE_URL` from env.

import { defineTasks } from "tel";
import { llmAction } from "tel/llm";

export default defineTasks([
  {
    name: "llm_action_example",
    chat_id: "987654321",
    chat_name: "@another_bot",
    async run(tg) {
      await llmAction(tg, "Send a dice emoji to start the game");
    },
  },
]);
