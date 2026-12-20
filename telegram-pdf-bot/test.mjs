#!/usr/bin/env node
// Mock tests for bot.mjs — no network, no real token.
// Run: BOT_TOKEN=test MINI_APP_URL=https://example.com/pdf-kit node test.mjs

process.env.BOT_TOKEN = process.env.BOT_TOKEN || "test-token";
process.env.MINI_APP_URL = process.env.MINI_APP_URL || "https://example.com/pdf-kit";
process.env.BOT_USERNAME = process.env.BOT_USERNAME || "pdfkit_tools_bot";

const bot = await import("./bot.mjs");

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

// Mock fetch capturing Telegram API calls
function mockFetch(calls) {
  return async (url, opts) => {
    const method = url.split("/").pop();
    const body = JSON.parse(opts.body);
    calls.push({ method, body });
    return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 1, username: "pdfkit_tools_bot" } }) };
  };
}

function testCtx(extra = {}) {
  const store = bot.emptyStore();
  return { store, persist: () => {}, botUsername: "pdfkit_tools_bot", ...extra };
}

// 1. /start reply shape
{
  const calls = [];
  await bot.handleUpdate(
    { update_id: 1, message: { message_id: 1, chat: { id: 42 }, from: { id: 7, first_name: "Siddarth" }, text: "/start" } },
    mockFetch(calls),
    testCtx()
  );
  const sent = calls.find((c) => c.method === "sendMessage");
  check("start: sends message", Boolean(sent));
  check("start: greets by name", sent?.body.text.includes("Siddarth"));
  const btn = sent?.body.reply_markup?.inline_keyboard?.[0]?.[0];
  check("start: web_app button URL from env + free startapp", btn?.web_app?.url === "https://example.com/pdf-kit?startapp=pro-0");
}

// 2. /tools lists all tools
{
  const calls = [];
  await bot.handleUpdate(
    { update_id: 2, message: { message_id: 2, chat: { id: 42 }, from: { id: 8 }, text: "/tools" } },
    mockFetch(calls),
    testCtx()
  );
  const sent = calls.find((c) => c.method === "sendMessage");
  check("tools: lists 12 tools", bot.TOOLS.length === 12 && sent?.body.text.includes("Compress PDF") && sent?.body.text.includes("Sign PDF"));
}

// 3. web_app_data parsing + reply
{
  const parsed = bot.parseWebAppData(JSON.stringify({ tool: "merge", fileName: "merged.pdf", pages: 9, status: "done" }));
  check("webapp: parses payload", parsed?.tool === "merge" && parsed?.pages === 9);
  check("webapp: rejects garbage", bot.parseWebAppData("not json") === null);
  const calls = [];
  await bot.handleUpdate(
    { update_id: 3, message: { message_id: 3, chat: { id: 42 }, from: { id: 9 }, web_app_data: { data: JSON.stringify({ tool: "compress", fileName: "small.pdf", pages: 3, status: "done" }) } } },
    mockFetch(calls),
    testCtx()
  );
  const sent = calls.find((c) => c.method === "sendMessage");
  check("webapp: replies with result", sent?.body.text.includes("Compress PDF") && sent?.body.text.includes("small.pdf"));
}

// 4. Callback query answers + tools
{
  const calls = [];
  await bot.handleUpdate(
    { update_id: 4, callback_query: { id: "cb1", data: "tools", message: { chat: { id: 42 } } } },
    mockFetch(calls),
    testCtx()
  );
  check("callback: answers query", calls.some((c) => c.method === "answerCallbackQuery"));
  check("callback: sends tools", calls.some((c) => c.method === "sendMessage" && c.body.text.includes("PDF Kit tools")));
}

// 5. Rate limit
{
  let limited = false;
  for (let i = 0; i < 25; i++) limited = bot.rateLimited(999, 1_000_000 + i);
  check("ratelimit: blocks after 20/min", limited === true);
  check("ratelimit: other user unaffected", bot.rateLimited(1000, 1_000_000) === false);
}

// 6. Unknown command + plain text guidance
{
  const calls = [];
  await bot.handleUpdate(
    { update_id: 5, message: { message_id: 5, chat: { id: 42 }, from: { id: 10 }, text: "/xyz" } },
    mockFetch(calls),
    testCtx()
  );
  check("unknown: guides to /tools", calls[0]?.body.text.includes("/tools"));
}

// 7. Stars invoice payloads
{
  const once = bot.buildInvoice(42, "pro_once");
  check("invoice once: XTR + empty provider_token", once.currency === "XTR" && once.provider_token === "");
  check("invoice once: 150 Stars, payload pro_once", once.prices[0].amount === 150 && once.payload === "pro_once");
  check("invoice once: no subscription_period", once.subscription_period === undefined);
  const monthly = bot.buildInvoice(42, "pro_monthly");
  check("invoice monthly: 250 Stars + subscription_period 2592000", monthly.prices[0].amount === 250 && monthly.subscription_period === 2592000);
  check("invoice: unknown plan rejected", bot.buildInvoice(42, "nope") === null);
}

// 8. /pro + buy callback sends invoice
{
  const calls = [];
  await bot.handleUpdate(
    { update_id: 6, message: { message_id: 6, chat: { id: 42 }, from: { id: 101 }, text: "/pro" } },
    mockFetch(calls),
    testCtx()
  );
  const sent = calls.find((c) => c.method === "sendMessage");
  check("pro: shows both plans", sent?.body.text.includes("150") && sent?.body.text.includes("250"));
  const calls2 = [];
  await bot.handleUpdate(
    { update_id: 7, callback_query: { id: "cb2", data: "buy_pro_monthly", from: { id: 101 }, message: { chat: { id: 42 } } } },
    mockFetch(calls2),
    testCtx()
  );
  const inv = calls2.find((c) => c.method === "sendInvoice");
  check("pro: buy callback sends Stars invoice", inv?.body.currency === "XTR" && inv?.body.payload === "pro_monthly" && inv?.body.subscription_period === 2592000);
}

// 9. Pre-checkout approval / rejection
{
  const calls = [];
  await bot.handleUpdate(
    { update_id: 8, pre_checkout_query: { id: "pc1", from: { id: 102 }, currency: "XTR", total_amount: 150, invoice_payload: "pro_once" } },
    mockFetch(calls),
    testCtx()
  );
  const ans = calls.find((c) => c.method === "answerPreCheckoutQuery");
  check("precheckout: approves valid payload", ans?.body.ok === true && ans?.body.pre_checkout_query_id === "pc1");
  const calls2 = [];
  await bot.handleUpdate(
    { update_id: 9, pre_checkout_query: { id: "pc2", from: { id: 102 }, currency: "XTR", total_amount: 1, invoice_payload: "pro_once" } },
    mockFetch(calls2),
    testCtx()
  );
  const ans2 = calls2.find((c) => c.method === "answerPreCheckoutQuery");
  check("precheckout: rejects wrong amount", ans2?.body.ok === false && Boolean(ans2?.body.error_message));
  check("precheckout: rejects unknown payload", bot.validatePreCheckout({ currency: "XTR", total_amount: 150, invoice_payload: "hack" }).ok === false);
}

// 10. Payment entitlement math
{
  const NOW = 1_700_000_000_000;
  const store = bot.emptyStore();
  const rec = bot.applyPayment(store, 201, { invoice_payload: "pro_monthly", total_amount: 250, telegram_payment_charge_id: "ch1" }, NOW);
  check("payment: subscription grants +30d", rec.proUntil === NOW + 2592000 * 1000 && rec.plan === "subscription");
  const rec2 = bot.applyPayment(store, 201, { invoice_payload: "pro_monthly", total_amount: 250, telegram_payment_charge_id: "ch2" }, NOW + 1000);
  check("payment: renewal stacks on remaining time", rec2.proUntil === NOW + 2 * 2592000 * 1000);
  const rec3 = bot.applyPayment(store, 202, { invoice_payload: "pro_once", total_amount: 150, telegram_payment_charge_id: "ch3" }, NOW);
  check("payment: lifetime unlock", rec3.plan === "lifetime" && bot.isPro(rec3, NOW + 10 * 365 * bot.DAY_MS) === true);
  const rec4 = bot.applyPayment(store, 203, { invoice_payload: "bogus", total_amount: 999 }, NOW);
  check("payment: unknown payload grants nothing", rec4.proUntil === null && rec4.payments.length === 0);
  check("payment: expired entitlement is not Pro", bot.isPro({ proUntil: NOW - 1 }, NOW) === false);
}

// 11. successful_payment update: persists + Pro startapp on open button
{
  const NOW = 1_700_000_000_000;
  const ctx = testCtx({ now: NOW });
  let persisted = false;
  ctx.persist = () => { persisted = true; };
  const calls = [];
  await bot.handleUpdate(
    { update_id: 10, message: { message_id: 10, chat: { id: 42 }, from: { id: 301 }, successful_payment: { currency: "XTR", total_amount: 250, invoice_payload: "pro_monthly", telegram_payment_charge_id: "ch9" } } },
    mockFetch(calls),
    ctx
  );
  const sent = calls.find((c) => c.method === "sendMessage");
  check("payment update: confirms + persists", persisted === true && sent?.body.text.includes("Payment received"));
  const btn = sent?.body.reply_markup?.inline_keyboard?.[0]?.[0];
  check("payment update: open button carries pro-1 startapp", btn?.web_app?.url === `https://example.com/pdf-kit?startapp=pro-1-${Math.floor((NOW + 2592000 * 1000) / 1000)}`);
  // /status now reports Pro
  const calls2 = [];
  await bot.handleUpdate(
    { update_id: 11, message: { message_id: 11, chat: { id: 42 }, from: { id: 301 }, text: "/status" } },
    mockFetch(calls2),
    ctx
  );
  check("status: reports Pro with expiry date", calls2[0]?.body.text.includes("Pro") && calls2[0]?.body.text.includes(new Date(NOW + 2592000 * 1000).toISOString().slice(0, 10)));
}

// 12. Referral capture + invite link
{
  const ctx = testCtx();
  const calls = [];
  await bot.handleUpdate(
    { update_id: 12, message: { message_id: 12, chat: { id: 42 }, from: { id: 401, first_name: "New" }, text: "/start ref_555" } },
    mockFetch(calls),
    ctx
  );
  check("referral: records referrer on /start", ctx.store.users["401"]?.referredBy === "555" && ctx.store.users["555"]?.referrals.includes("401"));
  check("referral: self-referral rejected", bot.recordReferral(ctx.store, 401, "401") === false);
  check("referral: first-touch wins", bot.recordReferral(ctx.store, 401, "777") === false && ctx.store.users["401"].referredBy === "555");
  check("referral: link format", bot.referralLink("pdfkit_tools_bot", 401) === "https://t.me/pdfkit_tools_bot?start=ref_401");
  const calls2 = [];
  await bot.handleUpdate(
    { update_id: 13, message: { message_id: 13, chat: { id: 42 }, from: { id: 402 }, text: "/invite" } },
    mockFetch(calls2),
    ctx
  );
  check("invite: sends personal link", calls2[0]?.body.text.includes("https://t.me/pdfkit_tools_bot?start=ref_402"));
}

// 13. Entitlement startapp encoding
{
  check("startapp: free user is pro-0", bot.proStartParam(null) === "pro-0");
  check("startapp: pro user encodes expiry", bot.proStartParam({ proUntil: 1_700_000_000_000 }, 1_600_000_000_000) === "pro-1-1700000000");
  check("startapp: expired user is pro-0", bot.proStartParam({ proUntil: 1000 }, 2000) === "pro-0");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
