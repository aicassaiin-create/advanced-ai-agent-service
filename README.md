# Advanced Real-Estate AI Agent — Multi-Agent Lead System

An advanced, multi-agent AI system for real-estate brokers and builders,
built on [Flowise](https://github.com/FlowiseAI/Flowise) (open-source core,
Apache 2.0). It answers property questions from a verified listings
knowledge base, qualifies and scores leads, books site visits, calculates
EMIs, and hands hot leads to a human — in English, Hindi, or Kannada.

Built by Siddarth Anand Benagi (GitHub: aicassaiin-create) as a
software-as-a-service offering for real-estate businesses in
Hubballi-Dharwad and beyond.

## What it does

- **Supervisor router** — detects intent (buy, rent, site visit, price
  question, EMI, human help) and routes to the right specialist.
- **RAG listings knowledge base** — answers grounded in the listings
  document (`demo/data/listings.md`); quotes only documented prices, never
  invents listings.
- **Lead qualification + scoring** — budget, location, timeline, loan need
  → Hot / Warm / Cold score with reasons.
- **Site-visit booking** — collects listing, date, time, name, phone and
  outputs a booking summary for seller confirmation.
- **EMI calculator tool** — loan amount, rate, tenure → monthly EMI.
- **Lead capture** — structured JSON per lead, ready for Google Sheets/CRM.
- **Memory** — remembers budget and location across the conversation.
- **Multilingual** — replies in the customer's language (English / Hindi /
  Kannada).
- **Human handoff** — clean summary for the broker whenever a human is
  needed.
- **Guardrails** — no invented prices, clarifying questions when unsure,
  document-verification advice before any payment.

## Demo

`demo/advanced-real-estate-agent-flow.json` — importable Flowise flow
(supervisor agentflow + RAG chatflow). Demo knowledge base:
`demo/data/listings.md` (8 Hubballi listings; 3 from live shortlist checks,
5 clearly marked samples). Architecture notes: `demo/ARCHITECTURE.md`.

Example conversation:

> **Customer:** I want a plot under 30 lakh in Hubballi.
> **Agent:** We have 3 plots in that range: Kusugal Road ₹15.90L (1,162 sq ft),
> Navanagar ₹27L (1,200 sq ft), Gokul SR Gardenia ₹30L (1,453 sq ft).
> Which area do you prefer, and when are you planning to buy?
> **Customer:** Navanagar. This month. Book a visit Sunday 11 am.
> **Agent:** Done — visit request noted for the Navanagar plot, Sunday 11:00 am.
> May I have your name and phone number to confirm with the seller?
> **Lead output:** `{score: "hot", budget_inr: 3000000, location: "Navanagar",
> timeline: "immediate", matched_listings: ["Navanagar plot ₹27L"], ...}`

## Pricing (service)

| Tier | Setup | Includes |
| --- | --- | --- |
| Basic | $50 | Website chat agent, listings knowledge base (up to 25 listings), lead capture to sheet |
| Standard | $120 | Everything in Basic + lead scoring, site-visit booking, EMI tool, multilingual replies |
| Premium | $250 | Everything in Standard + WhatsApp channel setup guidance, CRM/webhook lead delivery, priority tuning |
| Care plan | $30/month | Hosting support, listing updates, monthly performance report |

Prices are service pricing for setup and care; LLM/API usage and hosting
are billed at cost or bundled with agreed limits.

## WhatsApp channel

The agent runs on WhatsApp through Meta's official WhatsApp Business
Platform (Cloud API) — customers message the business number, the agent
answers inside the 24-hour service window, and approved templates handle
confirmations and follow-ups outside it. The full pack is in
[`whatsapp/`](whatsapp/):

- [`whatsapp/WHATSAPP-SETUP.md`](whatsapp/WHATSAPP-SETUP.md) — step-by-step
  setup: Meta app, WhatsApp Business Account, webhook bridge to the
  Flowise prediction endpoint, templates, 24-hour window rules, opt-in
  compliance, costs, and a testing checklist.
- [`whatsapp/lead-webhook-spec.md`](whatsapp/lead-webhook-spec.md) — the
  lead JSON schema, example payloads, and how to receive leads in Google
  Sheets/CRM with retry + idempotency rules.
- [`whatsapp/message-templates.txt`](whatsapp/message-templates.txt) —
  copy-paste templates (greeting, listing match, visit confirmation and
  reminder, day 1/3/7 follow-ups, document-check reminder, human handoff)
  in English, Hinglish, and Kanglish.

Setup needs the client's own Meta account and business verification;
no unofficial WhatsApp automation is used. Included in the **Premium**
tier (guided setup), available as an add-on to Standard.

## Lead Intelligence Dashboard

Every conversation emits a structured lead (see
`whatsapp/lead-webhook-spec.md`). The companion **Lead Intelligence
Dashboard** turns those leads into a working pipeline for the broker:

- **Leads pipeline** — live list of leads with name, phone, budget,
  location, timeline, and matched listings; filter by score, area, or
  booking status.
- **Scoring at a glance** — Hot / Warm / Cold with plain-language reasons,
  so the broker calls hot leads first.
- **Bookings board** — site-visit requests pending seller confirmation,
  confirmed visits, and completed visits with outcomes.
- **Follow-up drafts** — ready-to-send WhatsApp follow-ups (day 1/3/7) and
  call notes generated from each lead's summary; the broker approves
  before anything is sent.
- **Analytics** — leads per day, score mix, top locations and budgets,
  booking conversion, and language split (English/Hindi/Kannada).

The dashboard reads the same lead JSON the agent already produces, so it
works with website chat, WhatsApp, or both. Included in **Standard** and
**Premium** tiers; the Care plan covers listing updates and a monthly
performance report from the dashboard.

## Secure Memory

Customer memory (budgets, preferred areas, bookings, conversation
summaries) is personal data, so it is stored encrypted — never as
plaintext in a database or log. The [`secure-memory/`](secure-memory/)
module provides:

- **AES-256-GCM encryption per record**, with keys derived per tenant
  and per customer (HKDF) from a master key supplied only via
  environment variable.
- **Hashed customer IDs** — phone numbers are HMAC-hashed; the raw
  number is never stored.
- **PII redaction + injection stripping** — summaries are masked
  (phone/email/Aadhaar-like/PAN) and stripped of instruction-like lines
  before storage, so stored memory can never steer the agent.
- **Tenant isolation** — one broker's memory is cryptographically
  unreadable by another.
- **Retention & deletion** — per-type TTLs and crypto-shredding
  right-to-delete.
- **Hash-chained audit log** — every read/write is logged without PII;
  tampering breaks the chain.

Design, threat model, and DPDP notes: [`secure-memory/README.md`](secure-memory/README.md).
Flowise wiring guide: [`secure-memory/flowise-integration.md`](secure-memory/flowise-integration.md).
Tests: `node secure-memory/test.mjs` (12 tests, see
[`secure-memory/TEST-RESULTS.txt`](secure-memory/TEST-RESULTS.txt)).
Included in **Standard** and **Premium** tiers.

## Trading Bot Lab (paper-first, trainable)

[`trading-bot/`](trading-bot/) is a trainable trading research lab: models
learn from labelled candles and from the owner's approve/reject feedback,
trade **paper money only**, and are backtested walk-forward with fees,
slippage, a risk manager (position caps, ATR stops, drawdown kill-switch),
and honest metrics in `trading-bot/RESULTS.md`.

**v2 (strategy-based):** gradient-boosted trees + logistic ensemble over 35
causal features feeds selective strategies (Confluence, Breakout Momentum,
Mean Reversion) that trade only on regime + confluence + model agreement —
not every candle. The 93% win-rate benchmark was tested walk-forward on
real Coinbase BTC-USD hourly data (9,000 candles): **not hit** (best:
Breakout Momentum 44.0% win rate over 25 trades; model selective accuracy
46.4%). Full honest report: `trading-bot/BENCHMARK.md`.

**Disclaimers:** education/research tooling, not financial advice; no
profit is promised or implied; no live order code is enabled; no exchange
account is connected; market data comes from a public endpoint that needs
no API key, and no keys exist in this repo. See
[`trading-bot/README.md`](trading-bot/README.md) for the full risk
warnings and the guarded roadmap to live trading.

## Telegram PDF Bot

[`telegram-pdf-bot/`](telegram-pdf-bot/) is a Telegram companion bot for
the **PDF Kit Mini App** — a free, private PDF toolkit (compress, merge,
split, convert, rotate, protect, unlock, watermark, page numbers, text
extraction, signing) that runs entirely on the user's device inside
Telegram. The bot (raw Bot API, no SDK) provides `/start`, `/tools`,
`/help`, `/about`, a Mini App launch button, and friendly result replies;
files never reach the bot server. Includes a full BotFather setup guide
([`telegram-pdf-bot/SETUP.md`](telegram-pdf-bot/SETUP.md)), a Mini App
bridge snippet, and mock tests (12/12 pass). The bot token lives only in
server environment variables — never in this repo.

## How to run

Requirements: Node.js 18+ (tested on Node 24) and a Google Gemini API key.
The flows use the Google Generative AI chat model **gemini-2.5-flash** and
Google embeddings (text-embedding-004), with the exact system prompt in
`demo/agent-system-prompt.txt`.

**API key handling (important):** the Gemini API key is never written into
this repo, the flow JSON, or any file. In the Flowise UI go to
**Credentials → Add Credential → Google Generative AI**, paste the key
there, and attach that credential to every model and embedding node. The
key stays inside Flowise's encrypted credential store.

```bash
mkdir flowise-service && cd flowise-service
npm init -y
npm install flowise
PORT=3000 npx flowise start
```

Open `http://localhost:3000` and create the first admin account. Then:
1. **Credentials → Add Credential → Google Generative AI** — paste your
   Gemini API key (it is stored only in Flowise's credential store, never
   in files or this repo).
2. Import `demo/advanced-real-estate-agent-flow.json` (agentflow + RAG
   chatflow), or use the pre-created flows if running this VM's instance.
3. Attach the Google credential to every model/embedding node
   (gemini-2.5-flash + text-embedding-004).
4. Create a Document Store from `demo/data/listings.md`, upsert it, and
   attach it to the agentflow's Retriever node. (The RAG chatflow already
   embeds the listings text.)
5. Test in the chat panel with the questions in
   `demo/TEST-TRANSCRIPT.txt`.

For production: run behind HTTPS with Flowise auth enabled
(`FLOWISE_USERNAME` / `FLOWISE_PASSWORD`), use a persistent vector store,
and point lead output to your sheet/CRM webhook.

## Notes

- Flowise core is Apache 2.0; the enterprise folder is under a commercial
  licence and is not used here.
- Sample listings in the demo must be replaced with verified listings
  before client use. Prices are asking prices, not valuations.
- Site-visit bookings are requests until confirmed with the seller.
- EMI figures are estimates; actual bank terms differ.
