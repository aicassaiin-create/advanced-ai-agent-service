# Advanced Multi-Agent Real-Estate AI — Architecture

Flowise project for Siddarth's AI agents service (GitHub: aicassaiin-create).
Built on Flowise open-source core (Apache 2.0; enterprise folder excluded).

## System overview

One supervisor agent routes every conversation to specialist workers. All
property facts come from a RAG knowledge base over `data/listings.md`, so the
agent quotes only documented prices. Leads are qualified and scored, site
visits are booked, EMIs are calculated with a tool, and a structured lead
JSON is emitted for Google Sheets/CRM. Conversation memory keeps budget and
location across turns. Replies follow the user's language (English / Hindi /
Kannada).

## Layers

### 1. Supervisor / router agent
Classifies intent each turn: `buy`, `rent`, `site_visit`, `price_question`,
`emi_question`, `human_help`, `general`. Routes to the matching worker and
keeps the conversation on track. If intent is unclear, it asks one short
clarifying question instead of guessing.

### 2. RAG knowledge base (listings)
- Document: `data/listings.md` (8 Hubballi listings; 3 from the 19 Dec 2026
  shortlist, 5 clearly marked samples).
- Pipeline in Flowise: Text/Markdown file loader → Recursive Character Text
  Splitter (chunk 500, overlap 50) → embeddings → in-memory/Chroma vector
  store → Conversational Retrieval QA chain.
- Grounding rule: answer prices/areas only from retrieved chunks. If nothing
  relevant is retrieved, say the property is not currently listed and offer
  to record the requirement.

### 3. Lead qualification + scoring
Collects: property type, budget (₹), preferred location, timeline
(immediate / 1–3 months / exploring), loan needed (yes/no), name, phone.
Scoring:
- Hot: budget fits a listed property + timeline immediate/≤1 month + phone given.
- Warm: budget fits or near + timeline 1–3 months, or phone missing.
- Cold: exploring, no budget, or budget far below listings.
Score and reasons are included in the lead JSON.

### 4. Tools / actions
- `book_site_visit`: collects listing, date, time slot (9:00–18:00), name,
  phone → outputs a booking summary (seller confirmation still required).
- `save_lead`: emits structured JSON
  `{name, phone, intent, property_type, budget_inr, location, timeline,
  loan_needed, score, matched_listings[], visit:{date,time}, language,
  summary}` — ready to paste into Google Sheets/CRM or POST to a webhook.
- `emi_calculator`: EMI = P·r·(1+r)^n / ((1+r)^n − 1), r = annual rate/1200,
  n = years×12. Inputs: loan amount, annual rate %, tenure years.
- `human_handoff`: on request or low confidence, produces a short summary
  for the human agent (requirement, budget, matched listings, next step).

### 5. Memory
Buffer window memory (last 10 exchanges) so budget, location and chosen
listing persist across turns without re-asking.

### 6. Multilingual
System prompt instructs: detect the user's language (English, Hindi in
Devanagari or Hinglish, Kannada) and reply in the same language/script.
Prices always in ₹ with lakh wording (e.g. ₹27 lakh).

### 7. Guardrails (in system prompt)
- Never invent listings, prices, areas or availability.
- Quote only retrieved/documented facts; label sample listings as samples.
- Ask one clarifying question when unsure.
- Offer a human agent on request, on complaint, or after two failed answers.
- Advise document verification before any token payment; no legal/financial
  advice beyond general information.
- Collect phone only for follow-up/visit booking; state why.

## Flowise build notes (version installed on the VM)

Flowise 3.x supports Agentflow (multi-agent) with Supervisor/Worker nodes,
tool nodes, and chatflows with retrieval chains + memory. The exported file
`advanced-real-estate-agent-flow.json` contains:
- an Agentflow-style supervisor graph (router + workers + tools), and
- a chatflow retrieval chain (loader → splitter → embeddings → vector store
  → Conversational Retrieval QA with memory).
Node credentials are placeholders. Import via Flowise UI
(Import Chatflow / Agentflow) and attach credentials.

## What is needed to go live

1. **LLM API key** (required): Google Gemini (gemini-2.5-flash, verified live 20 Dec 2026) Add as
   a Flowise credential and select it on the chat model + supervisor nodes.
   No key is bundled — do not hardcode keys in the flow JSON.
2. **Embeddings**: Google embeddings (text-embedding-004) with the same credential, or a local model
   (Ollama `nomic-embed-text`) for the RAG store; then run the document
   upsert once.
3. **Vector store**: in-memory works for the demo; use Chroma/Pinecone for
   persistence in production.
4. **Lead sink**: point `save_lead` output to Google Sheets (Apps Script
   webhook), a CRM, or email/WhatsApp notification to the broker.
5. **Hosting**: run Flowise behind HTTPS with auth (set
   `FLOWISE_USERNAME`/`FLOWISE_PASSWORD` or platform auth) before exposing
   publicly; embed the chat widget on the client site or connect WhatsApp
   via the client's official WhatsApp Business API.
6. **Real listings**: replace sample listings 4–8 with verified listings and
   re-upsert the document store.

## Honest limits

- Without an LLM key the flow structure imports but cannot answer.
- Site-visit "booking" is a request summary until a human/seller confirms.
- EMI output is an estimate; banks' actual rates/fees differ.
- Prices are asking prices from listing checks, not valuations.
