# PDF Kit Bot — Setup Guide

Two pieces to set up: **(1) the Mini App page** (static, HTTPS) and
**(2) the bot** (BotFather + `bot.mjs`). Total time: ~15 minutes.

> 🔐 The bot token is a secret. It goes only into your server's environment
> variables — never into chat, GitHub, or the Mini App page.

---

## 1. Host the Mini App (get its HTTPS URL)

Pick any static host; the Mini App is a single static page:

- **Muse artifact public link** — share the `pdf-kit-mini-app` artifact and
  use its public URL.
- **GitHub Pages** — push the exported HTML to a repo, enable Pages.
- **Netlify / Vercel** — drag-and-drop or git deploy.

Telegram requires **HTTPS** for Mini Apps. Note the final URL — you will use
it as `MINI_APP_URL` below and in BotFather.

## 2. Create the bot with BotFather

Open Telegram, chat with **@BotFather**:

1. Send `/newbot`.
2. **Name** (display name, can have spaces): `PDF Kit`
3. **Username** (must be unique, end in `bot`): e.g. `pdfkit_tools_bot`
   — try short, memorable variants if taken.
4. BotFather replies with your **token** (`123456789:AA...`). Copy it into
   your server env as `BOT_TOKEN`. If it ever leaks, use `/revoke` in
   BotFather immediately.

## 3. Configure the bot profile

Still in @BotFather, select your bot:

- `/setdescription` →
  `Free PDF tools inside Telegram: compress, merge, split, convert, protect & more. Files are processed on your device — never uploaded. Tap Start to open PDF Kit.`
- `/setabouttext` →
  `PDF Kit — private PDF tools in Telegram. 12 tools, no uploads, no sign-up.`
- `/setuserpic` → upload a clean square logo (512×512 PNG, bold "PDF" mark).
- `/setcommands` → paste:
  ```
  start - Open PDF Kit
  tools - List all PDF tools
  pro - ToolKit Pro plans (Stars)
  status - Your Pro status
  invite - Your referral link
  help - How PDF Kit works
  about - About PDF Kit
  ```
- `/setmenubutton` → choose your bot → send the Mini App URL → button text:
  `Open PDF Kit`. This puts a permanent Mini App button next to the
  message box. (Note: the menu button can't carry per-user Pro state — the
  bot's own Open buttons do. Menu-button launches open in free mode.)

### Payments note — Telegram Stars need no BotFather setup

ToolKit Pro (`/pro`) uses **Telegram Stars** (`currency: "XTR"`, empty
`provider_token`). There is **no provider token to obtain and no payments
section to configure in BotFather** — Stars invoices work for any bot as
soon as `bot.mjs` is running. Do NOT connect a fiat payment provider for
these plans. Earned Stars are withdrawn later via Fragment (TON wallet);
see README for the economics. Optional env vars: `BOT_USERNAME` (else
fetched via `getMe`), `ENTITLEMENTS_PATH`, `REFERRAL_STARS_PERCENT`.

## 4. Run the bot

Requirements: Node.js 18+ (uses built-in `fetch`).

```bash
cd telegram-pdf-bot
BOT_TOKEN=123456789:AA... MINI_APP_URL=https://your-miniapp-url node bot.mjs
```

You should see `PDF Kit bot started (long polling)`. Keep it running with
your host's process manager (systemd, pm2, Railway/Render service, etc.).

**Webhook alternative:** for production scale, switch from long polling to
`setWebhook` with an HTTPS endpoint that calls the same `handleUpdate`
function. Long polling is fine to launch.

## 5. Testing checklist (in Telegram)

- [ ] Open your bot → `/start` shows welcome + **🚀 Open PDF Kit** button
- [ ] Menu button (next to message box) opens the Mini App full-screen
- [ ] `/tools` lists all 12 tools
- [ ] `/help` and `/about` reply correctly
- [ ] In the Mini App: compress a PDF → result downloads
- [ ] Merge two PDFs → page count correct
- [ ] Theme follows your Telegram light/dark mode
- [ ] Sending 25 quick messages triggers the friendly rate-limit reply
- [ ] Bot works in a group chat via `/start@your_bot_username`
- [ ] `/pro` shows both plans; buying (use a second account / small test)
      completes and `/status` then shows Pro with an expiry date
- [ ] After payment, the confirmation's Open button launches the Mini App
      with Pro UI enabled (`startapp=pro-1-…`)
- [ ] `/invite` link opened by another account records the referral
      (`/status` count goes up)
- [ ] `entitlements.json` appears next to `bot.mjs` on the host and is
      NOT committed to git

## 6. Going further (optional)

- **Payments hardening:** Pro gating in the static Mini App is UX-only
  (URL param). Before gating anything valuable, add a small backend that
  validates Telegram `initData` (HMAC) and checks `entitlements.json`
  server-side. Verify current Stars terms in Telegram's docs.
- **Analytics:** log anonymous tool-usage counts from `web_app_data`
  (tool name only — never file contents).
- **Scale:** move to webhooks + a queue if traffic grows; the Mini App
  itself scales for free because processing is on-device.
