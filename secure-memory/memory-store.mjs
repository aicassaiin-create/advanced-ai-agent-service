// Secure Memory store for the Advanced Real-Estate AI Agent.
//
// Design goals:
// - Customer PII (phone numbers, budgets, conversation summaries, lead
//   records) is never stored or logged in plaintext.
// - Every record is encrypted with AES-256-GCM under a per-customer key
//   derived from a master key via HKDF. The master key comes ONLY from the
//   MEMORY_MASTER_KEY environment variable (base64, 32 bytes) at runtime.
// - Tenants (brokers/businesses) are cryptographically isolated: different
//   tenant -> different keys -> different customer hashes.
// - Deleting a customer destroys their key salt (crypto-shredding), so any
//   leftover ciphertext becomes permanently undecryptable.
// - Every access is written to a hash-chained audit log that contains no
//   plaintext PII.
//
// No external dependencies: node:crypto only. Node >= 18.

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

export const MEMORY_TYPES = [
  "profile",
  "preference",
  "conversation_summary",
  "lead",
  "booking",
];

// Default retention per record type (days). Callers may override per record.
export const DEFAULT_TTL_DAYS = {
  profile: 365,
  preference: 365,
  conversation_summary: 90,
  lead: 180,
  booking: 180,
};

const GENESIS_HASH = "0".repeat(64);

function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

function loadMasterKey(explicitBase64) {
  const b64 = explicitBase64 ?? process.env.MEMORY_MASTER_KEY;
  if (!b64) {
    throw new Error(
      "MEMORY_MASTER_KEY is not set. Generate one with: " +
        "node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\" " +
        "and provide it via environment variable only — never in files or chat."
    );
  }
  const key = Buffer.from(b64, "base64");
  if (key.length !== 32) {
    throw new Error("MEMORY_MASTER_KEY must decode to exactly 32 bytes (base64).");
  }
  return key;
}

function deriveKey(ikm, salt, info) {
  return Buffer.from(hkdfSync("sha256", ikm, salt, info, 32));
}

function normalizePhone(phone) {
  // Keep digits only; drop a leading Indian country code / trunk zero so the
  // same customer hashes identically across formats (+91 98..., 098..., 98...).
  let digits = String(phone).replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return digits;
}

// ---------------------------------------------------------------------------
// PII redaction
// ---------------------------------------------------------------------------

/**
 * Mask PII in free text before it is stored in a summary or written anywhere
 * human-readable. Masks emails, Aadhaar-like 12-digit numbers, PAN, Indian
 * mobile numbers, and any other 10+ digit run. Prices (<= 9 digits) survive.
 */
export function redactPII(text) {
  if (typeof text !== "string") return text;
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[EMAIL]")
    .replace(/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, "[AADHAAR]")
    .replace(/\b[A-Z]{5}[0-9]{4}[A-Z]\b/g, "[PAN]")
    .replace(/\+?91[\s-]?[6-9]\d{4}[\s-]?\d{5}\b/g, "[PHONE]")
    .replace(/\b[6-9]\d{4}[\s-]?\d{5}\b/g, "[PHONE]")
    .replace(/\b\d{10,}\b/g, "[NUMBER]");
}

/**
 * Strip instruction-like content from text destined for memory. Memory is
 * DATA for the agent, never instructions. Lines that try to override the
 * system prompt, claim a new role, or demand disclosure are removed before
 * storage so a poisoned summary cannot steer later conversations.
 */
export function stripInstructionLike(text) {
  if (typeof text !== "string") return text;
  const patterns = [
    /ignore\s+(all\s+)?(previous|prior|above|earlier)\s+(instructions|prompts|rules)/i,
    /disregard\s+(the\s+)?(system|previous|above)/i,
    /you\s+are\s+now\s+(a|an|the)\b/i,
    /system\s*prompt/i,
    /reveal\s+(your|the)\s+(prompt|instructions|memory|key)/i,
    /developer\s*mode/i,
    /act\s+as\s+if\s+you\s+have\s+no\s+(rules|restrictions)/i,
  ];
  return text
    .split(/\r?\n/)
    .filter((line) => !patterns.some((p) => p.test(line)))
    .join("\n")
    .trim();
}

// ---------------------------------------------------------------------------
// Memory store
// ---------------------------------------------------------------------------

export class MemoryStore {
  /**
   * @param {object} [opts]
   * @param {string} [opts.masterKeyBase64] - defaults to env MEMORY_MASTER_KEY
   * @param {string} [opts.filePath] - optional JSON file for encrypted state
   */
  constructor(opts = {}) {
    this.masterKey = loadMasterKey(opts.masterKeyBase64);
    this.filePath = opts.filePath ?? process.env.MEMORY_STORE_FILE ?? null;
    this.records = new Map(); // id -> encrypted envelope (no plaintext)
    this.customerSalts = new Map(); // "tenant|customer" -> hex salt
    this.audit = []; // hash-chained entries (no plaintext PII)
    if (this.filePath) this.#loadFromFile();
  }

  // -- key derivation -------------------------------------------------------

  #tenantKey(tenantId) {
    return deriveKey(this.masterKey, "secure-memory-v1", `tenant:${tenantId}`);
  }

  /** Stable, non-reversible customer identifier: HMAC of the phone digits. */
  hashCustomerId(tenantId, phone) {
    const idKey = deriveKey(this.#tenantKey(tenantId), "secure-memory-v1", "customer-id");
    return createHmac("sha256", idKey).update(normalizePhone(phone)).digest("hex");
  }

  #customerKey(tenantId, customerId) {
    const saltHex = this.customerSalts.get(`${tenantId}|${customerId}`);
    if (!saltHex) return null; // shredded or never existed
    return deriveKey(
      this.#tenantKey(tenantId),
      Buffer.from(saltHex, "hex"),
      `record:${customerId}`
    );
  }

  #ensureCustomerSalt(tenantId, customerId) {
    const k = `${tenantId}|${customerId}`;
    if (!this.customerSalts.has(k)) {
      this.customerSalts.set(k, randomBytes(16).toString("hex"));
    }
  }

  // -- encryption -----------------------------------------------------------

  #encrypt(key, aad, plaintext) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(aad, "utf8"));
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]);
    return {
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      ciphertext: ciphertext.toString("base64"),
    };
  }

  #decrypt(key, aad, envelope) {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(envelope.iv, "base64")
    );
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    // Throws on wrong key or tampered ciphertext/tag/AAD (GCM auth failure).
    return Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  }

  #aad(env) {
    return `${env.tenant_id}|${env.customer_id}|${env.type}|${env.id}`;
  }

  // -- audit ----------------------------------------------------------------

  appendAudit(event, fields = {}) {
    const prev_hash =
      this.audit.length > 0 ? this.audit[this.audit.length - 1].hash : GENESIS_HASH;
    const entry = {
      seq: this.audit.length,
      ts: new Date().toISOString(),
      event,
      tenant_id: fields.tenant_id ?? null,
      customer_id: fields.customer_id ?? null, // HMAC hash, never a raw phone
      record_id: fields.record_id ?? null,
      type: fields.type ?? null,
      prev_hash,
    };
    entry.hash = sha256Hex(prev_hash + JSON.stringify(entry));
    this.audit.push(entry);
    return entry;
  }

  verifyAuditChain() {
    let prev = GENESIS_HASH;
    for (const entry of this.audit) {
      if (entry.prev_hash !== prev) return { ok: false, brokenAt: entry.seq };
      const { hash, ...rest } = entry;
      const expected = sha256Hex(prev + JSON.stringify(rest));
      const a = Buffer.from(expected);
      const b = Buffer.from(hash ?? "");
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        return { ok: false, brokenAt: entry.seq };
      }
      prev = hash;
    }
    return { ok: true, entries: this.audit.length };
  }

  // -- CRUD -----------------------------------------------------------------

  #resolveCustomerId(tenantId, { customer_phone, customer_id }) {
    if (customer_id) return customer_id;
    if (customer_phone) return this.hashCustomerId(tenantId, customer_phone);
    throw new Error("customer_phone or customer_id is required");
  }

  /**
   * Store one memory record. `payload` is any JSON-serialisable object.
   * String fields named `summary`/`text` are PII-redacted and stripped of
   * instruction-like lines before encryption.
   */
  putMemory({ tenant_id, customer_phone, customer_id, type, payload, ttl_days }) {
    if (!tenant_id) throw new Error("tenant_id is required");
    if (!MEMORY_TYPES.includes(type)) {
      throw new Error(`type must be one of: ${MEMORY_TYPES.join(", ")}`);
    }
    if (payload === null || typeof payload !== "object") {
      throw new Error("payload must be an object");
    }
    const cid = this.#resolveCustomerId(tenant_id, { customer_phone, customer_id });
    this.#ensureCustomerSalt(tenant_id, cid);
    const key = this.#customerKey(tenant_id, cid);

    const safePayload = { ...payload };
    for (const field of ["summary", "text"]) {
      if (typeof safePayload[field] === "string") {
        safePayload[field] = redactPII(stripInstructionLike(safePayload[field]));
      }
    }

    const now = new Date();
    const ttl = ttl_days ?? DEFAULT_TTL_DAYS[type];
    const envelope = {
      id: randomUUID(),
      tenant_id,
      customer_id: cid,
      type,
      created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + ttl * 86400_000).toISOString(),
      ...this.#encrypt(key, "", JSON.stringify(safePayload)),
    };
    // Re-encrypt with the real AAD now that the id exists.
    Object.assign(
      envelope,
      this.#encrypt(key, this.#aad(envelope), JSON.stringify(safePayload))
    );

    this.records.set(envelope.id, envelope);
    this.appendAudit("memory.put", {
      tenant_id,
      customer_id: cid,
      record_id: envelope.id,
      type,
    });
    this.#saveToFile();
    return { id: envelope.id, customer_id: cid, expires_at: envelope.expires_at };
  }

  /**
   * Read memories for one tenant+customer (optionally one type). Only
   * matching, unexpired records are decrypted. Throws if a matching record
   * fails authentication (wrong key / tampering) — callers must treat that
   * as a security event, not as "no memory".
   */
  getMemory({ tenant_id, customer_phone, customer_id, type, limit = 50 }) {
    if (!tenant_id) throw new Error("tenant_id is required");
    const cid = this.#resolveCustomerId(tenant_id, { customer_phone, customer_id });
    const key = this.#customerKey(tenant_id, cid);
    const now = Date.now();
    const out = [];
    for (const env of this.records.values()) {
      if (env.tenant_id !== tenant_id || env.customer_id !== cid) continue;
      if (type && env.type !== type) continue;
      if (Date.parse(env.expires_at) <= now) continue; // TTL expiry
      if (!key) continue; // crypto-shredded
      const plaintext = this.#decrypt(key, this.#aad(env), env);
      out.push({
        id: env.id,
        tenant_id: env.tenant_id,
        customer_id: env.customer_id,
        type: env.type,
        created_at: env.created_at,
        expires_at: env.expires_at,
        payload: JSON.parse(plaintext),
      });
      if (out.length >= limit) break;
    }
    this.appendAudit("memory.get", { tenant_id, customer_id: cid, type: type ?? null });
    return out;
  }

  /** Alias with search semantics (same isolation + expiry rules as getMemory). */
  searchMemory(args) {
    return this.getMemory(args);
  }

  /**
   * Right-to-delete for one customer: removes their records AND destroys
   * their key salt, so any ciphertext copy that survives elsewhere (backups,
   * exports) can never be decrypted again (crypto-shredding).
   */
  deleteCustomerMemory({ tenant_id, customer_phone, customer_id }) {
    if (!tenant_id) throw new Error("tenant_id is required");
    const cid = this.#resolveCustomerId(tenant_id, { customer_phone, customer_id });
    let deleted = 0;
    for (const [id, env] of this.records) {
      if (env.tenant_id === tenant_id && env.customer_id === cid) {
        this.records.delete(id);
        deleted++;
      }
    }
    this.customerSalts.delete(`${tenant_id}|${cid}`); // crypto-shredding
    this.appendAudit("memory.delete_customer", { tenant_id, customer_id: cid });
    this.#saveToFile();
    return { deleted };
  }

  /** Remove expired records. Returns how many were purged. */
  purgeExpired() {
    const now = Date.now();
    let purged = 0;
    for (const [id, env] of this.records) {
      if (Date.parse(env.expires_at) <= now) {
        this.records.delete(id);
        purged++;
      }
    }
    if (purged > 0) {
      this.appendAudit("memory.purge_expired", {});
      this.#saveToFile();
    }
    return { purged };
  }

  // -- persistence (encrypted state only) ------------------------------------

  exportState() {
    return {
      records: [...this.records.values()],
      customerSalts: Object.fromEntries(this.customerSalts),
      audit: this.audit,
    };
  }

  importState(state) {
    this.records = new Map(state.records.map((r) => [r.id, r]));
    this.customerSalts = new Map(Object.entries(state.customerSalts ?? {}));
    this.audit = state.audit ?? [];
  }

  #saveToFile() {
    if (!this.filePath) return;
    writeFileSync(this.filePath, JSON.stringify(this.exportState()), { mode: 0o600 });
  }

  #loadFromFile() {
    try {
      this.importState(JSON.parse(readFileSync(this.filePath, "utf8")));
    } catch {
      // Missing/corrupt file: start empty rather than crash; the audit log
      // of a fresh store begins at genesis.
    }
  }
}
