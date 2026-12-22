// Smart inline button selection using System One (JEV) API.
// Reads `TYPESAFE_API_KEY` or `JEV_API_KEY` from environment variables by default.

import { defineTasks } from "tel";
import { jevClick } from "tel/jev";

export default defineTasks([
  {
    name: "jev_verify_button",
    chat_id: "1122334455",
    chat_name: "@verify_bot",
    async run(tg) {
      await tg.sendText("/verify");
      const res = await jevClick(tg, {
        instructions: "选择正确的验证按钮",
      });
      console.info(`JEV clicked \`${res.buttonText}\`:`, res.value);
    },
  },
]);
