#!/usr/bin/env node
// PDF Kit Telegram Bot — companion bot for the PDF Kit / ToolKit Mini App.
//
// Architecture: this bot is a launcher + messenger + payments desk. All PDF
// processing happens client-side inside the Mini App (in the user's Telegram
// WebView), so user files never reach this server. The only state the bot
// keeps is Pro entitlements + referral links in entitlements.json.
//
// Required environment variables (never hardcode these):
//   BOT_TOKEN    — token from @BotFather (keep secret, server-side only)
//   MINI_APP_URL — public HTTPS URL of the Mini App
// Optional:
//   BOT_USERNAME        — bot username without @ (else fetched via getMe)
//   ENTITLEMENTS_PATH   — where to store entitlements.json (default: next to bot.mjs)
//   REFERRAL_STARS_PERCENT — future referral revenue share % (default 0 = record-only stub)
//
// Run:  BOT_TOKEN=... MINI_APP_URL=https://... node bot.mjs

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BOT_TOKEN = process.env.BOT_TOKEN;
const MINI_APP_URL = process.env.MINI_APP_URL;

if (!BOT_TOKEN || !MINI_APP_URL) {
  console.error(
    "Missing configuration.\n" +
    "Set BOT_TOKEN (from @BotFather) and MINI_APP_URL (public HTTPS URL of the Mini App).\n" +
    "Example: BOT_TOKEN=123456:ABC... MINI_APP_URL=https://example.com/pdf-kit node bot.mjs"
  );
  process.exit(1);
}

const API = `https://api.telegram.org/bot${BOT_TOKEN}`;
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
export const ENTITLEMENTS_PATH = process.env.ENTITLEMENTS_PATH || join(MODULE_DIR, "entitlements.json");
export const REFERRAL_STARS_PERCENT = Number(process.env.REFERRAL_STARS_PERCENT || 0);

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

export const TOOLS = [
  { id: "compress", icon: "🗜️", name: "Compress PDF", desc: "Reduce PDF file size" },
  { id: "merge", icon: "🔀", name: "Merge PDF", desc: "Combine multiple PDFs into one" },
  { id: "split", icon: "✂️", name: "Split PDF", desc: "Split a PDF into separate pages/files" },
  { id: "pdf-to-jpg", icon: "🖼️", name: "PDF to JPG", desc: "Convert PDF pages to images" },
  { id: "jpg-to-pdf", icon: "📄", name: "JPG to PDF", desc: "Convert images into a PDF" },
  { id: "rotate", icon: "🔄", name: "Rotate PDF", desc: "Rotate pages 90/180/270 degrees" },
  { id: "protect", icon: "🔒", name: "Protect PDF", desc: "Add a password to a PDF" },
  { id: "unlock", icon: "🔓", name: "Unlock PDF", desc: "Remove a PDF password you own" },
  { id: "watermark", icon: "💧", name: "Watermark", desc: "Stamp text on every page" },
  { id: "page-numbers", icon: "🔢", name: "Page Numbers", desc: "Add page numbers" },
  { id: "pdf-to-text", icon: "📝", name: "PDF to Text", desc: "Extract text from a PDF" },
  { id: "sign", icon: "✍️", name: "Sign PDF", desc: "Draw/type a signature onto a PDF" },
];

export function startText(firstName = "there") {
  return (
    `👋 Hi ${firstName}! Welcome to *PDF Kit*.\n\n` +
    `All your PDF tools in one place — compress, merge, split, convert, protect and more.\n\n` +
    `🔒 *Private by design:* files are processed inside the Mini App on your device. ` +
    `They are never uploaded to this bot's server.\n\n` +
    `Tap the button below to open PDF Kit 👇`
  );
}

export function toolsText() {
  const lines = TOOLS.map((t) => `${t.icon} *${t.name}* — ${t.desc}`);
  return `🧰 *PDF Kit tools*\n\n${lines.join("\n")}\n\nTap below to open the Mini App and pick a tool.`;
}

export function helpText() {
  return (
    `ℹ️ *How PDF Kit works*\n\n` +
    `1. Tap *Open PDF Kit* (or the menu button).\n` +
    `2. Choose a tool and pick your file.\n` +
    `3. Adjust options, tap the main button, download the result.\n\n` +
    `Files stay on your device — processing happens in the Mini App, not on a server.\n\n` +
    `Commands:\n/start — welcome + open button\n/tools — list all tools\n` +
    `/pro — ToolKit Pro plans (Telegram Stars)\n/status — your Pro status\n` +
    `/invite — your referral link\n/help — this help\n/about — about PDF Kit`
  );
}

export function aboutText() {
  return (
    `📄 *PDF Kit*\n\n` +
    `A free, private PDF toolkit that runs inside Telegram as a Mini App.\n\n` +
    `• 12 tools: compress, merge, split, convert, rotate, protect, unlock, watermark, page numbers, text extraction, signing\n` +
    `• No uploads: everything runs on your device\n` +
    `• No sign-up needed\n` +
    `• Optional ToolKit Pro via Telegram Stars (/pro)\n\n` +
    `Built by Siddarth Anand Benagi.`
  );
}

// ---------------------------------------------------------------------------
// ToolKit Pro — Telegram Stars plans
// ---------------------------------------------------------------------------

export const DAY_MS = 24 * 60 * 60 * 1000;
export const SUBSCRIPTION_PERIOD_SEC = 2592000; // 30 days, Telegram's fixed monthly period
export const LIFETIME_UNTIL_MS = Date.UTC(2100, 0, 1);

export const PLANS = {
  pro_once: {
    payload: "pro_once",
    amount: 150,
    title: "ToolKit Pro — Lifetime Unlock",
    description: "One-time payment. Unlocks ToolKit Pro features for this Telegram account.",
    label: "Pro Lifetime Unlock",
    subscriptionPeriod: null,
  },
  pro_monthly: {
    payload: "pro_monthly",
    amount: 250,
    title: "ToolKit Pro — Monthly",
    description: "Monthly subscription. Renews automatically every 30 days; cancel anytime in Telegram settings.",
    label: "Pro Monthly",
    subscriptionPeriod: SUBSCRIPTION_PERIOD_SEC,
  },
};

// Build a sendInvoice payload. Telegram Stars use currency "XTR" and an
// EMPTY provider_token — no payment provider needs to be connected.
export function buildInvoice(chatId, payload) {
  const plan = PLANS[payload];
  if (!plan) return null;
  const invoice = {
    chat_id: chatId,
    title: plan.title,
    description: plan.description,
    payload: plan.payload,
    provider_token: "",
    currency: "XTR",
    prices: [{ label: plan.label, amount: plan.amount }],
  };
  if (plan.subscriptionPeriod) invoice.subscription_period = plan.subscriptionPeriod;
  return invoice;
}

// Validate a pre_checkout_query before approving it. Telegram gives us ~10s
// to answer; anything unexpected must be rejected, never approved blindly.
export function validatePreCheckout(query) {
  const plan = PLANS[query?.invoice_payload];
  if (!plan) return { ok: false, error_message: "Unknown product. Please try /pro again." };
  if (query.currency !== "XTR") return { ok: false, error_message: "Only Telegram Stars (XTR) payments are accepted." };
  if (query.total_amount !== plan.amount) return { ok: false, error_message: "Price mismatch. Please reopen /pro and try again." };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Entitlements store (entitlements.json on the bot host)
// Shape: { users: { "<telegramId>": {
//   proUntil: <ms epoch|null>, plan: "lifetime"|"subscription"|null,
//   referredBy: <id|null>, referrals: [<id>...],
//   referralStarsEarned: <number, ledger only>,
//   payments: [{ payload, amount, chargeId, at }]
// } } }
// ---------------------------------------------------------------------------

export function emptyStore() {
  return { users: {} };
}

export function loadStore(path = ENTITLEMENTS_PATH) {
  try {
    if (!existsSync(path)) return emptyStore();
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || typeof parsed.users !== "object") return emptyStore();
    return parsed;
  } catch {
    return emptyStore();
  }
}

export function saveStore(store, path = ENTITLEMENTS_PATH) {
  writeFileSync(path, JSON.stringify(store, null, 2));
}

export function userRecord(store, userId) {
  const key = String(userId);
  if (!store.users[key]) {
    store.users[key] = { proUntil: null, plan: null, referredBy: null, referrals: [], referralStarsEarned: 0, payments: [] };
  }
  return store.users[key];
}

export function getEntitlement(store, userId) {
  return store.users[String(userId)] || null;
}

export function isPro(ent, now = Date.now()) {
  return Boolean(ent && ent.proUntil && ent.proUntil > now);
}

// Apply a successful_payment to the store. Returns the updated record.
// - pro_once (lifetime unlock): proUntil jumps to year 2100.
// - pro_monthly (subscription): extends +30 days from max(now, current proUntil),
//   so renewals stack instead of overwriting paid time.
export function applyPayment(store, userId, payment, now = Date.now()) {
  const rec = userRecord(store, userId);
  const payload = payment?.invoice_payload;
  if (payload === "pro_once") {
    rec.proUntil = LIFETIME_UNTIL_MS;
    rec.plan = "lifetime";
  } else if (payload === "pro_monthly") {
    if (rec.plan !== "lifetime") {
      const base = Math.max(now, rec.proUntil || 0);
      rec.proUntil = base + SUBSCRIPTION_PERIOD_SEC * 1000;
      rec.plan = "subscription";
    }
  } else {
    return rec; // unknown payload: record nothing, grant nothing
  }
  rec.payments.push({
    payload,
    amount: payment.total_amount ?? null,
    chargeId: payment.telegram_payment_charge_id || null,
    at: new Date(now).toISOString(),
  });
  // Referral ledger stub: when REFERRAL_STARS_PERCENT > 0 we record what the
  // referrer would earn. Paying it out (e.g. as Stars via a future reward
  // flow) is a deliberate future switch — nothing is sent automatically.
  if (REFERRAL_STARS_PERCENT > 0 && rec.referredBy) {
    const referrer = userRecord(store, rec.referredBy);
    referrer.referralStarsEarned += Math.floor(((payment.total_amount || 0) * REFERRAL_STARS_PERCENT) / 100);
  }
  return rec;
}

// ---------------------------------------------------------------------------
// Mini App launch with entitlement (honest pattern)
//
// The bot appends ?startapp=pro-1-<proUntilEpochSec> (or pro-0) to the
// Mini App URL on its web_app buttons. The static Mini App reads this (or
// Telegram's initDataUnsafe.start_param) ONLY to decide what UI to show.
// This is UX gating, not security: anyone can edit the URL. The entitlement
// in entitlements.json on this host is the source of truth. Real enforcement
// requires a backend that validates Telegram initData (HMAC) per request —
// documented in README. The BotFather menu button cannot carry per-user
// params, so menu-button launches open in free mode until re-opened via bot.
// ---------------------------------------------------------------------------

export function proStartParam(ent, now = Date.now()) {
  if (!isPro(ent, now)) return "pro-0";
  return `pro-1-${Math.floor(ent.proUntil / 1000)}`;
}

export function miniAppUrl(ent, now = Date.now()) {
  const sep = MINI_APP_URL.includes("?") ? "&" : "?";
  return `${MINI_APP_URL}${sep}startapp=${proStartParam(ent, now)}`;
}

export function startKeyboard(ent = null, now = Date.now()) {
  return {
    inline_keyboard: [
      [{ text: "🚀 Open PDF Kit", web_app: { url: miniAppUrl(ent, now) } }],
      [
        { text: "🧰 Tools", callback_data: "tools" },
        { text: "⭐ Pro", callback_data: "pro" },
        { text: "ℹ️ Help", callback_data: "help" },
      ],
    ],
  };
}

export function openKeyboard(ent = null, now = Date.now()) {
  return {
    inline_keyboard: [[{ text: "🚀 Open PDF Kit", web_app: { url: miniAppUrl(ent, now) } }]],
  };
}

export function proKeyboard() {
  return {
    inline_keyboard: [
      [{ text: `⭐ Lifetime Unlock — ${PLANS.pro_once.amount} Stars`, callback_data: "buy_pro_once" }],
      [{ text: `⭐ Monthly — ${PLANS.pro_monthly.amount} Stars/mo`, callback_data: "buy_pro_monthly" }],
    ],
  };
}

export function proText(ent, now = Date.now()) {
  const status = statusLine(ent, now);
  return (
    `⭐ *ToolKit Pro*\n\n${status}\n\n` +
    `• *Lifetime Unlock* — ${PLANS.pro_once.amount} Stars, one-time\n` +
    `• *Monthly* — ${PLANS.pro_monthly.amount} Stars/month, auto-renews, cancel anytime in Telegram settings\n\n` +
    `Payments use Telegram Stars (XTR). Core PDF tools stay free — Pro unlocks the premium extras in the Mini App.`
  );
}

export function statusLine(ent, now = Date.now()) {
  if (!isPro(ent, now)) return "🆓 You are on the *Free* plan.";
  if (ent.plan === "lifetime") return "⭐ You have *Pro (Lifetime)*. Thank you!";
  const until = new Date(ent.proUntil).toISOString().slice(0, 10);
  return `⭐ You have *Pro* until *${until}* (UTC).`;
}

export function statusText(ent, now = Date.now()) {
  const referrals = ent?.referrals?.length || 0;
  return (
    `👤 *Your PDF Kit status*\n\n${statusLine(ent, now)}\n` +
    `🤝 Friends joined via your link: *${referrals}*\n\n` +
    (isPro(ent, now)
      ? "Open the Mini App below — Pro is switched on for you."
      : "Tap /pro to see Pro plans, or keep using the free tools.")
  );
}

// ---------------------------------------------------------------------------
// Referrals (stub): /invite -> t.me/<bot>?start=ref_<userId>;
// /start ref_<id> records the referrer (first-touch, no self-referrals).
// ---------------------------------------------------------------------------

export function referralLink(botUsername, userId) {
  return `https://t.me/${botUsername}?start=ref_${userId}`;
}

export function parseStartRef(text) {
  const m = /^\/start(?:@\w+)?\s+ref_(\d+)\s*$/.exec((text || "").trim());
  return m ? m[1] : null;
}

export function recordReferral(store, userId, refId) {
  if (!refId || String(refId) === String(userId)) return false;
  const rec = userRecord(store, userId);
  if (rec.referredBy) return false; // first-touch only
  rec.referredBy = String(refId);
  const referrer = userRecord(store, refId);
  if (!referrer.referrals.includes(String(userId))) referrer.referrals.push(String(userId));
  return true;
}

// ---------------------------------------------------------------------------
// Rate limiting: max 20 messages per user per minute (simple sliding window)
// ---------------------------------------------------------------------------

const rateBuckets = new Map(); // userId -> timestamps[]

export function rateLimited(userId, now = Date.now(), limit = 20, windowMs = 60_000) {
  const arr = (rateBuckets.get(userId) || []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) {
    rateBuckets.set(userId, arr);
    return true;
  }
  arr.push(now);
  rateBuckets.set(userId, arr);
  return false;
}

// ---------------------------------------------------------------------------
// Telegram API helpers (raw fetch, no SDK)
// ---------------------------------------------------------------------------

async function api(method, payload, fetchImpl = fetch) {
  const res = await fetchImpl(`${API}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) {
    throw new Error(`Telegram API ${method} failed: ${data.description || res.status}`);
  }
  return data.result;
}

export async function sendMessage(chatId, text, extra = {}, fetchImpl = fetch) {
  return api("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "Markdown",
    disable_web_page_preview: true,
    ...extra,
  }, fetchImpl);
}

export async function sendInvoice(chatId, payload, fetchImpl = fetch) {
  const invoice = buildInvoice(chatId, payload);
  if (!invoice) throw new Error(`Unknown plan: ${payload}`);
  return api("sendInvoice", invoice, fetchImpl);
}

let cachedBotUsername = process.env.BOT_USERNAME || null;
export async function getBotUsername(fetchImpl = fetch) {
  if (cachedBotUsername) return cachedBotUsername;
  const me = await api("getMe", {}, fetchImpl);
  cachedBotUsername = me.username;
  return cachedBotUsername;
}

// ---------------------------------------------------------------------------
// Update handling (exported for tests)
// ctx: { store, persist(store), now, botUsername } — injectable for tests.
// ---------------------------------------------------------------------------

export function parseWebAppData(raw) {
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object") return null;
    return {
      tool: typeof data.tool === "string" ? data.tool : "unknown",
      fileName: typeof data.fileName === "string" ? data.fileName : "",
      pages: Number.isFinite(data.pages) ? data.pages : null,
      status: typeof data.status === "string" ? data.status : "done",
    };
  } catch {
    return null;
  }
}

export function webAppResultText(result) {
  const tool = TOOLS.find((t) => t.id === result.tool);
  const toolName = tool ? `${tool.icon} ${tool.name}` : "PDF Kit";
  if (result.status !== "done") {
    return `⚠️ Something went wrong in ${toolName}. Please try again in the Mini App.`;
  }
  const file = result.fileName ? ` *${result.fileName}*` : "";
  const pages = result.pages != null ? ` (${result.pages} page${result.pages === 1 ? "" : "s"})` : "";
  return `✅ ${toolName} finished${file}${pages}. Your file was processed on your device — nothing was uploaded. Need another tool?`;
}

export async function handleUpdate(update, fetchImpl = fetch, ctx = {}) {
  const now = ctx.now ?? Date.now();
  const store = ctx.store ?? loadStore(ctx.storePath);
  const persist = ctx.persist ?? ((s) => saveStore(s, ctx.storePath));

  // Pre-checkout: must be answered fast; never rate-limit payments.
  if (update.pre_checkout_query) {
    const q = update.pre_checkout_query;
    const verdict = validatePreCheckout(q);
    await api("answerPreCheckoutQuery", {
      pre_checkout_query_id: q.id,
      ok: verdict.ok,
      ...(verdict.ok ? {} : { error_message: verdict.error_message }),
    }, fetchImpl);
    return;
  }

  const msg = update.message;
  const cb = update.callback_query;

  // Inline button callbacks
  if (cb) {
    const chatId = cb.message?.chat?.id;
    await api("answerCallbackQuery", { callback_query_id: cb.id }, fetchImpl).catch(() => {});
    if (!chatId) return;
    const ent = getEntitlement(store, cb.from?.id ?? chatId);
    if (cb.data === "tools") {
      await sendMessage(chatId, toolsText(), { reply_markup: openKeyboard(ent, now) }, fetchImpl);
    } else if (cb.data === "help") {
      await sendMessage(chatId, helpText(), { reply_markup: openKeyboard(ent, now) }, fetchImpl);
    } else if (cb.data === "pro") {
      await sendMessage(chatId, proText(ent, now), { reply_markup: proKeyboard() }, fetchImpl);
    } else if (cb.data === "buy_pro_once" || cb.data === "buy_pro_monthly") {
      await sendInvoice(chatId, cb.data === "buy_pro_once" ? "pro_once" : "pro_monthly", fetchImpl);
    }
    return;
  }

  if (!msg) return;
  const chatId = msg.chat.id;
  const userId = msg.from?.id ?? chatId;

  // Successful payment: grant entitlement, then confirm in chat.
  if (msg.successful_payment) {
    const rec = applyPayment(store, userId, msg.successful_payment, now);
    persist(store);
    await sendMessage(
      chatId,
      `🎉 Payment received — thank you!\n\n${statusLine(rec, now)}\n\nOpen PDF Kit below and Pro will be switched on.`,
      { reply_markup: openKeyboard(rec, now) },
      fetchImpl
    );
    return;
  }

  if (rateLimited(userId, now)) {
    await sendMessage(chatId, "⏳ Slow down a little — please wait a few seconds and try again.", {}, fetchImpl);
    return;
  }

  const ent = getEntitlement(store, userId);

  // Data sent back from the Mini App via Telegram.WebApp.sendData
  if (msg.web_app_data?.data) {
    const result = parseWebAppData(msg.web_app_data.data);
    if (result) {
      await sendMessage(chatId, webAppResultText(result), { reply_markup: openKeyboard(ent, now) }, fetchImpl);
    } else {
      await sendMessage(chatId, "✅ Got it! Open PDF Kit again for your next file.", { reply_markup: openKeyboard(ent, now) }, fetchImpl);
    }
    return;
  }

  const text = (msg.text || "").trim();
  const command = text.split(/\s+/)[0].toLowerCase().replace(/@\w+$/, "");

  switch (command) {
    case "/start": {
      const ref = parseStartRef(text);
      if (ref && recordReferral(store, userId, ref)) persist(store);
      await sendMessage(chatId, startText(msg.from?.first_name || "there"), { reply_markup: startKeyboard(getEntitlement(store, userId), now) }, fetchImpl);
      break;
    }
    case "/tools":
      await sendMessage(chatId, toolsText(), { reply_markup: openKeyboard(ent, now) }, fetchImpl);
      break;
    case "/pro":
      await sendMessage(chatId, proText(ent, now), { reply_markup: proKeyboard() }, fetchImpl);
      break;
    case "/status":
      await sendMessage(chatId, statusText(ent, now), { reply_markup: openKeyboard(ent, now) }, fetchImpl);
      break;
    case "/invite": {
      const username = ctx.botUsername || (await getBotUsername(fetchImpl));
      await sendMessage(
        chatId,
        `🤝 *Invite friends to PDF Kit*\n\nYour personal link:\n${referralLink(username, userId)}\n\nShare it — friends who start the bot from your link are counted here. Check /status anytime.`,
        {},
        fetchImpl
      );
      break;
    }
    case "/help":
      await sendMessage(chatId, helpText(), { reply_markup: openKeyboard(ent, now) }, fetchImpl);
      break;
    case "/about":
      await sendMessage(chatId, aboutText(), { reply_markup: openKeyboard(ent, now) }, fetchImpl);
      break;
    default:
      if (text.startsWith("/")) {
        await sendMessage(chatId, "I don't know that command yet. Try /tools or tap below 👇", { reply_markup: openKeyboard(ent, now) }, fetchImpl);
      } else {
        await sendMessage(
          chatId,
          "Send me no files here — PDF Kit works inside the Mini App, right on your device 🔒 Tap below to open it.",
          { reply_markup: openKeyboard(ent, now) },
          fetchImpl
        );
      }
  }
}

// ---------------------------------------------------------------------------
// Long polling loop
// ---------------------------------------------------------------------------

export async function poll(fetchImpl = fetch, { once = false } = {}) {
  let offset = 0;
  console.log("PDF Kit bot started (long polling). Mini App:", MINI_APP_URL);
  for (;;) {
    try {
      const updates = await api("getUpdates", { offset, timeout: 30, allowed_updates: ["message", "callback_query", "pre_checkout_query"] }, fetchImpl);
      for (const update of updates) {
        offset = update.update_id + 1;
        try {
          await handleUpdate(update, fetchImpl);
        } catch (err) {
          console.error("handleUpdate error:", err.message);
        }
      }
    } catch (err) {
      console.error("Polling error:", err.message);
      await new Promise((r) => setTimeout(r, 3000));
    }
    if (once) break;
  }
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  poll().catch((err) => {
    console.error("Fatal:", err.message);
    process.exit(1);
  });
}
