# slack_lockin

lock in twinnnnn

A slack bot that tracks huddles to see who locked in :D

Start a huddle, run `/lockin-frfrfr start`, and the bot tracks who joins and for how long. Every hour it DMs each person to log a short video of their progress, and when everyone leaves it posts the results. Only people in `@lockin-team` can use it. Rules are at [lockin.ckacha.dev](https://lockin.ckacha.dev).

Built with Slack's Bolt for JavaScript (Socket Mode) and Node's built-in SQLite.

To run it, create a Slack app from `manifest.json`, copy `.env.example` to `.env` and fill it in, then run `npm install` and `npm run dev`.
