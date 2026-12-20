# PDF Kit — Telegram Bot + Mini App

A free, private PDF toolkit that lives inside Telegram. The bot is the front
door; the Mini App does all the work **on the user's device** — files are
never uploaded to a server.

## Architecture

```
User in Telegram
      │
      ├─ /start ─────────────► bot.mjs (this folder, long polling)
      │                          └─ replies with "Open PDF Kit" web_app button
      │
      └─ taps button ────────► PDF Kit Mini App (static web page, HTTPS)
                                 ├─ PDF tools run client-side (pdf-lib etc.)
                                 ├─ result downloads inside Telegram
                                 └─ optional: sendData({tool, fileName, pages})
                                      └─► bot replies "✅ Merge PDF finished"
```

- **Bot (`bot.mjs`)** — dependency-light Node (raw Bot API via `fetch`, no
  SDK). Commands: `/start`, `/tools`, `/help`, `/about`; inline keyboard with
  a `web_app` button; per-user rate limit; friendly handling of
  `web_app_data` results.
- **Mini App** — a static page (Muse artifact `pdf-kit-mini-app`) holding
  the tools. `miniapp-bridge.js` wires it to Telegram (theme sync,
  MainButton, haptics, result reporting).
- **Privacy** — no file ever reaches the bot server. The bot only sees
  Telegram IDs and small JSON result summaries the Mini App chooses to send.

## Tools (mirrored in the Mini App)

🗜️ Compress · 🔀 Merge · ✂️ Split · 🖼️ PDF→JPG · 📄 JPG→PDF · 🔄 Rotate ·
🔒 Protect · 🔓 Unlock · 💧 Watermark · 🔢 Page numbers · 📝 PDF→Text ·
✍️ Sign

## Monetization options (general info)

- **Telegram Stars tips** — let happy users tip in Stars (Telegram's in-app
  currency) via a simple invoice flow.
- **Premium unlock via Stars** — keep core tools free; unlock extras
  (batch processing, higher page limits) for a small Stars payment.
- **Channel/group upsell** — a linked channel with tips and updates.
- Keep it compliant: no spam, no forced joins to use basic tools, clear
  pricing, and follow Telegram's Bot API and payments terms. Verify current
  Stars revenue-share rules in Telegram's docs before launching payments.

## Deployment options

| Piece | Options |
|---|---|
| Mini App (static) | Muse artifact public link · GitHub Pages · Netlify · Vercel — any HTTPS static host |
| Bot (Node) | Any small VPS / Railway / Render / Fly.io; or webhook mode behind HTTPS |

The bot needs only two environment variables: `BOT_TOKEN` and
`MINI_APP_URL`. See `SETUP.md` for the full BotFather walkthrough.

## Files

- `bot.mjs` — the bot
- `miniapp-bridge.js` — paste-in bridge for the Mini App page
- `SETUP.md` — BotFather + hosting + testing walkthrough
- `test.mjs` — mock tests (no network/token): `node test.mjs`

Built by Siddarth Anand Benagi.
