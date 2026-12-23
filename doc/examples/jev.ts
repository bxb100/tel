// Smart inline button selection using System One (JEV) API.

import { Operator } from "tel";

const op = Operator.from({
  session_path: "session.sqlite",
  jev: {
    apiKey: "YOUR_JEV_API_KEY",
  },
});

await op.run([
  {
    name: "jev_verify_button",
    chat_id: "1122334455",
    chat_name: "@verify_bot",
    async run(tg, host) {
      await tg.sendText("/verify");
      const res = await host.jev({
        instructions: "选择正确的验证按钮",
      });
      console.info(`JEV clicked \`${res.buttonText}\`:`, res.value);
    },
  },
]);
