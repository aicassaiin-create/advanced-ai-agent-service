# Security

## API keys are never stored in this repository

- No API keys, tokens, or passwords exist in this repo, its flow JSON, or its git history. This was verified by code search on 20 Dec 2026.
- The Gemini API key belongs only in Flowise's encrypted credential store (Flowise UI -> Credentials -> Google Generative AI). The exported flow in `demo/advanced-real-estate-agent-flow.json` ships with empty credential fields.
- `.env` files and Flowise runtime data are git-ignored.

## Customer memory protections

Agent memory (customer budgets, areas, bookings, conversation summaries,
lead records) is handled by the [`secure-memory/`](secure-memory/) module:

- Records are encrypted with AES-256-GCM under per-tenant, per-customer
  keys derived (HKDF) from a master key supplied only via the
  `MEMORY_MASTER_KEY` environment variable. The key is never in this
  repo, the flow JSON, or any file.
- Customer phone numbers are stored only as HMAC hashes. Summaries are
  PII-redacted (phone/email/Aadhaar-like/PAN masked) and stripped of
  instruction-like content before encryption.
- Tenants are cryptographically isolated; records expire by TTL; customer
  deletion crypto-shreds their key salt so leftover ciphertext is
  permanently unreadable.
- Every memory access is written to a hash-chained audit log containing
  no plaintext PII; tampering is detectable (`verifyAuditChain()`).
- The memory HTTP API requires a bearer token (`MEMORY_API_TOKEN`,
  constant-time compare), rate-limits per IP, returns generic errors,
  and logs method/path/status only.

Full design and threat model: [`secure-memory/README.md`](secure-memory/README.md).

## If you deploy this

1. Create your own Gemini API key in Google AI Studio.
2. Paste it only into the Flowise credential screen of your own instance — never into files, chat, or commits.
3. Restrict the key in Google AI Studio (API restriction: Generative Language API) and rotate it if you ever suspect exposure.
4. Run Flowise behind HTTPS with authentication enabled for production use.
