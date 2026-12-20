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
