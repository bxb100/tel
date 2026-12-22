// Basic Telegram actions: text, dice, inline button click, cron, and random delay.

import { defineTasks } from "tel";

export default defineTasks([
  {
    name: "daily_checkin",
    chat_id: "123456789",
    chat_name: "@example_bot",
    // Optional 5-field or 6-field UTC cron trigger:
    // cron: "0 0 9 * * *",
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
