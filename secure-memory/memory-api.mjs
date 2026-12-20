// Secure Memory HTTP API — tiny node:http service, no dependencies.
//
// Endpoints (all JSON):
//   GET    /health                          -> { ok: true }            (no auth)
//   POST   /memory                          -> store one record        (auth)
//   GET    /memory?tenant=&customer=&type=  -> read records            (auth)
//   DELETE /memory/customer                 -> delete one customer     (auth)
//
// Security:
// - Bearer token from env MEMORY_API_TOKEN, compared in constant time.
// - Master key from env MEMORY_MASTER_KEY (see memory-store.mjs).
// - Simple per-IP rate limit (60 requests/minute).
// - Request bodies capped at 64 KB; non-JSON rejected.
// - Errors are generic; responses never contain keys or stack traces.
// - Logs contain method/path/status only — never payloads or PII.
//
// Run:  MEMORY_MASTER_KEY=<base64-32-bytes> MEMORY_API_TOKEN=<token> \
//       node secure-memory/memory-api.mjs
// Put it behind HTTPS (reverse proxy) in production; bind to localhost.

import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { MemoryStore, MEMORY_TYPES } from "./memory-store.mjs";

const MAX_BODY_BYTES = 64 * 1024;
const RATE_LIMIT_PER_MINUTE = 60;

function tokenMatches(provided, expected) {
  if (!provided || !expected) return false;
  const a = createHash("sha256").update(String(provided)).digest();
  const b = createHash("sha256").update(String(expected)).digest();
  return timingSafeEqual(a, b);
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function createMemoryApiServer(store, { token } = {}) {
  const apiToken = token ?? process.env.MEMORY_API_TOKEN;
  if (!apiToken) throw new Error("MEMORY_API_TOKEN is not set");
  const hits = new Map(); // ip -> { windowStart, count }

  function rateLimited(ip) {
    const now = Date.now();
    const rec = hits.get(ip) ?? { windowStart: now, count: 0 };
    if (now - rec.windowStart > 60_000) {
      rec.windowStart = now;
      rec.count = 0;
    }
    rec.count++;
    hits.set(ip, rec);
    return rec.count > RATE_LIMIT_PER_MINUTE;
  }

  function authorized(req) {
    const header = req.headers.authorization ?? "";
    const [scheme, value] = header.split(" ");
    return scheme === "Bearer" && tokenMatches(value, apiToken);
  }

  async function parseJsonBody(req) {
    const ctype = req.headers["content-type"] ?? "";
    if (!ctype.includes("application/json")) throw new Error("bad_content_type");
    const raw = await readBody(req);
    return raw ? JSON.parse(raw) : {};
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const route = `${req.method} ${url.pathname}`;
    let status = 500;
    try {
      if (rateLimited(req.socket.remoteAddress ?? "unknown")) {
        status = 429;
        return sendJson(res, status, { error: "rate_limited" });
      }
      if (route === "GET /health") {
        status = 200;
        return sendJson(res, status, { ok: true });
      }
      if (!authorized(req)) {
        status = 401;
        return sendJson(res, status, { error: "unauthorized" });
      }

      if (route === "POST /memory") {
        const body = await parseJsonBody(req);
        if (!body.tenant_id || !MEMORY_TYPES.includes(body.type) || !body.payload) {
          status = 400;
          return sendJson(res, status, { error: "bad_request" });
        }
        const result = store.putMemory({
          tenant_id: String(body.tenant_id),
          customer_phone: body.customer_phone,
          customer_id: body.customer_id,
          type: body.type,
          payload: body.payload,
          ttl_days: body.ttl_days,
        });
        status = 201;
        return sendJson(res, status, result);
      }

      if (route === "GET /memory") {
        const tenant = url.searchParams.get("tenant");
        const customer = url.searchParams.get("customer");
        const customerId = url.searchParams.get("customer_id");
        const type = url.searchParams.get("type") ?? undefined;
        if (!tenant || (!customer && !customerId)) {
          status = 400;
          return sendJson(res, status, { error: "bad_request" });
        }
        if (type && !MEMORY_TYPES.includes(type)) {
          status = 400;
          return sendJson(res, status, { error: "bad_request" });
        }
        const records = store.getMemory({
          tenant_id: tenant,
          customer_phone: customer ?? undefined,
          customer_id: customerId ?? undefined,
          type,
        });
        status = 200;
        return sendJson(res, status, { records });
      }

      if (route === "DELETE /memory/customer") {
        const body = await parseJsonBody(req);
        if (!body.tenant_id || (!body.customer_phone && !body.customer_id)) {
          status = 400;
          return sendJson(res, status, { error: "bad_request" });
        }
        const result = store.deleteCustomerMemory({
          tenant_id: String(body.tenant_id),
          customer_phone: body.customer_phone,
          customer_id: body.customer_id,
        });
        status = 200;
        return sendJson(res, status, result);
      }

      status = 404;
      return sendJson(res, status, { error: "not_found" });
    } catch (err) {
      // Generic errors only — never leak internals, keys, or payload data.
      status = err.message === "too_large" ? 413 : 400;
      return sendJson(res, status, { error: "bad_request" });
    } finally {
      console.log(`${route} -> ${status}`); // no payloads, no PII
    }
  });

  return server;
}

// Run directly: node secure-memory/memory-api.mjs
if (import.meta.url === `file://${process.argv[1]}`) {
  const store = new MemoryStore();
  const server = createMemoryApiServer(store);
  const port = Number(process.env.PORT ?? 8787);
  server.listen(port, "127.0.0.1", () => {
    console.log(`secure-memory API listening on 127.0.0.1:${port}`);
  });
}
