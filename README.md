# alienus-browser

Alienus's browser worker: one isolated headful browser per GitHub Actions run (real Google Chrome when available, else
Patchright Chromium), steered step by step by Alienus's brain over a signed channel. Public repo; nothing private is in
it or its logs (job inputs are encrypted; logins, cookies and files come over TLS and are never printed).

- `agent.mjs`: the worker. `policy.mjs`: challenge caps (5 min / 12 attempts per challenge, no strategy after 2 fails),
  then one honest message to David with a **Take over** button. `takeover.mjs`: live screen (x11vnc on the job's virtual
  display -> a WebSocket bridge on a one-time 256-bit path -> a free cloudflared quick tunnel), 30 min max.
- `docs/screen/` (published from the `gh-pages` branch): the Telegram Mini App David opens from the button. It proves
  who he is with Telegram's signed initData; Alienus checks it with the bot token and only then hands over the session.
- Tests: `node --test test/policy.test.mjs`.
