// Basic Telegram actions: text, dice, inline button click, and random startup delay.
// Run directly: `bun doc/examples/basic.ts --session-path <session.sqlite>`
// Bundle:       `bun build doc/examples/basic.ts --target=bun --outfile dist/tasks.js`

import { Operator } from "tel";

const op = Operator.from({
  session_path: "session.sqlite",
});

await op.run([
  {
    name: "daily_checkin",
    chat_id: "123456789",
    chat_name: "@example_bot",
    // Optional random startup delay in seconds (1..=delay):
    delay: 30,
    async run(tg, host) {
      await tg.sendText("/checkin");
      await host.sleep(1000);

      const res = await tg.click("签到");
      console.info("Click result:", res);

      await tg.sendDice("🎲");
    },
  },
]);
