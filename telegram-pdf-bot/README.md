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
  SDK). Commands: `/start`, `/tools`, `/pro`, `/status`, `/invite`, `/help`,
  `/about`; inline keyboard with a `web_app` button; per-user rate limit;
  friendly handling of `web_app_data` results; Telegram Stars payments with
  entitlements stored in `entitlements.json` on the bot host.
- **Mini App** — a static page (ToolKit) holding the tools.
  `miniapp-bridge.js` wires it to Telegram (theme sync, MainButton, haptics,
  result reporting, Pro UX gating via the `startapp` param).
- **Privacy** — no file ever reaches the bot server. The bot only sees
  Telegram IDs, payment records, referral links, and small JSON result
  summaries the Mini App chooses to send.

## Tools (mirrored in the Mini App)

🗜️ Compress · 🔀 Merge · ✂️ Split · 🖼️ PDF→JPG · 📄 JPG→PDF · 🔄 Rotate ·
🔒 Protect · 🔓 Unlock · 💧 Watermark · 🔢 Page numbers · 📝 PDF→Text ·
✍️ Sign

## Monetization — ToolKit Pro via Telegram Stars (implemented)

`/pro` sells two plans with native Telegram Stars invoices (`currency: "XTR"`,
empty `provider_token` — Stars need **no payment provider** and no BotFather
payments setup):

| Plan | Price | Payload | Entitlement |
|---|---|---|---|
| Pro Lifetime Unlock | 150 Stars one-time | `pro_once` | `proUntil` = year 2100, plan `lifetime` |
| Pro Monthly | 250 Stars / 30 days | `pro_monthly` (`subscription_period: 2592000`) | `proUntil` extends +30d per payment (renewals stack) |

Flow: `/pro` → inline buy button → `sendInvoice` → `pre_checkout_query`
(validated: payload + XTR + exact amount, else rejected) →
`successful_payment` → entitlement written to `entitlements.json` →
confirmation message whose Open button carries the Pro `startapp` param.
`/status` reports the user's plan, expiry and referral count. Prices are
launch placeholders in `PLANS` in `bot.mjs` — reprice before promoting
(a lifetime price below the monthly price is a launch promo, not a strategy).

**Stars economics (general info, verify current terms in Telegram's docs):**
users buy Stars in-app; developers cash out Stars via **Fragment** (TON).
The cash-out value works out to roughly **1 Star ≈ $0.013** (about 150
Stars ≈ $1.95, 250 Stars ≈ $3.25 before any platform/chain fees and price
movement). Withdrawal goes through Fragment to a TON wallet; keep records
for tax purposes and check local rules for digital-goods income.

**Entitlement & the Mini App — honest limits.** The bot opens the Mini App
with `?startapp=pro-1-<proUntilEpochSec>` (or `pro-0`) on its `web_app`
buttons; the static page (via `miniapp-bridge.js` → `PdfKitBridge.entitlement`)
uses it only to show/hide Pro UI. This is **UX gating, not security**:
anyone can edit the URL and fake `pro-1-…`. The source of truth is
`entitlements.json` on the bot host. The BotFather menu button cannot carry
per-user params, so menu-button launches start in free mode. Real
enforcement requires a backend that validates Telegram `initData` (HMAC-SHA256
with the bot token) on each request and checks the entitlement server-side —
add that before gating anything valuable behind Pro.

**Referrals (stub).** `/invite` gives `t.me/<bot>?start=ref_<userId>`;
`/start ref_<id>` records the referrer (first-touch, self-referrals
rejected) in `entitlements.json`. Set `REFERRAL_STARS_PERCENT` (e.g. `20`)
to start recording a per-referrer Stars ledger on each referred payment —
paying that ledger out is a deliberate future switch, nothing is sent
automatically.

Keep it compliant: no spam, no forced joins to use basic tools, clear
pricing, follow Telegram's Bot API and Stars terms.

## Deployment options

| Piece | Options |
|---|---|
| Mini App (static) | Muse artifact public link · GitHub Pages · Netlify · Vercel — any HTTPS static host |
| Bot (Node) | Any small VPS / Railway / Render / Fly.io; or webhook mode behind HTTPS |

The bot needs only two environment variables: `BOT_TOKEN` and
`MINI_APP_URL` (optional: `BOT_USERNAME`, `ENTITLEMENTS_PATH`,
`REFERRAL_STARS_PERCENT`). See `SETUP.md` for the full BotFather walkthrough.
`entitlements.json` is runtime state (user IDs + payment records) — it is
git-ignored and must never be committed.

## Files

- `bot.mjs` — the bot (launcher + Stars payments + entitlements + referrals)
- `miniapp-bridge.js` — paste-in bridge for the Mini App page
- `SETUP.md` — BotFather + hosting + testing walkthrough
- `test.mjs` — mock tests (no network/token): `node test.mjs`
- `entitlements.json` — created at runtime on the host (git-ignored)

Built by Siddarth Anand Benagi.
