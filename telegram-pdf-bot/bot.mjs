#!/usr/bin/env node
// PDF Kit Telegram Bot — companion bot for the PDF Kit Mini App.
//
// Architecture: this bot is only a launcher + messenger. All PDF processing
// happens client-side inside the Mini App (in the user's Telegram WebView),
// so user files never reach this server.
//
// Required environment variables (never hardcode these):
//   BOT_TOKEN    — token from @BotFather (keep secret, server-side only)
//   MINI_APP_URL — public HTTPS URL of the PDF Kit Mini App
//
// Run:  BOT_TOKEN=... MINI_APP_URL=https://... node bot.mjs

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
    `Commands:\n/start — welcome + open button\n/tools — list all tools\n/help — this help\n/about — about PDF Kit`
  );
}

export function aboutText() {
  return (
    `📄 *PDF Kit*\n\n` +
    `A free, private PDF toolkit that runs inside Telegram as a Mini App.\n\n` +
    `• 12 tools: compress, merge, split, convert, rotate, protect, unlock, watermark, page numbers, text extraction, signing\n` +
    `• No uploads: everything runs on your device\n` +
    `• No sign-up needed\n\n` +
    `Built by Siddarth Anand Benagi.`
  );
}

export function startKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "🚀 Open PDF Kit", web_app: { url: MINI_APP_URL } }],
      [
        { text: "🧰 Tools", callback_data: "tools" },
        { text: "ℹ️ Help", callback_data: "help" },
      ],
    ],
  };
}

export function openKeyboard() {
  return {
    inline_keyboard: [[{ text: "🚀 Open PDF Kit", web_app: { url: MINI_APP_URL } }]],
  };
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

// ---------------------------------------------------------------------------
// Update handling (exported for tests)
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

export async function handleUpdate(update, fetchImpl = fetch) {
  const msg = update.message;
  const cb = update.callback_query;

  // Inline button callbacks
  if (cb) {
    const chatId = cb.message?.chat?.id;
    await api("answerCallbackQuery", { callback_query_id: cb.id }, fetchImpl).catch(() => {});
    if (!chatId) return;
    if (cb.data === "tools") {
      await sendMessage(chatId, toolsText(), { reply_markup: openKeyboard() }, fetchImpl);
    } else if (cb.data === "help") {
      await sendMessage(chatId, helpText(), { reply_markup: openKeyboard() }, fetchImpl);
    }
    return;
  }

  if (!msg) return;
  const chatId = msg.chat.id;
  const userId = msg.from?.id ?? chatId;

  if (rateLimited(userId)) {
    await sendMessage(chatId, "⏳ Slow down a little — please wait a few seconds and try again.", {}, fetchImpl);
    return;
  }

  // Data sent back from the Mini App via Telegram.WebApp.sendData
  if (msg.web_app_data?.data) {
    const result = parseWebAppData(msg.web_app_data.data);
    if (result) {
      await sendMessage(chatId, webAppResultText(result), { reply_markup: openKeyboard() }, fetchImpl);
    } else {
      await sendMessage(chatId, "✅ Got it! Open PDF Kit again for your next file.", { reply_markup: openKeyboard() }, fetchImpl);
    }
    return;
  }

  const text = (msg.text || "").trim();
  const command = text.split(/\s+/)[0].toLowerCase().replace(/@\w+$/, "");

  switch (command) {
    case "/start":
      await sendMessage(chatId, startText(msg.from?.first_name || "there"), { reply_markup: startKeyboard() }, fetchImpl);
      break;
    case "/tools":
      await sendMessage(chatId, toolsText(), { reply_markup: openKeyboard() }, fetchImpl);
      break;
    case "/help":
      await sendMessage(chatId, helpText(), { reply_markup: openKeyboard() }, fetchImpl);
      break;
    case "/about":
      await sendMessage(chatId, aboutText(), { reply_markup: openKeyboard() }, fetchImpl);
      break;
    default:
      if (text.startsWith("/")) {
        await sendMessage(chatId, "I don't know that command yet. Try /tools or tap below 👇", { reply_markup: openKeyboard() }, fetchImpl);
      } else {
        await sendMessage(
          chatId,
          "Send me no files here — PDF Kit works inside the Mini App, right on your device 🔒 Tap below to open it.",
          { reply_markup: openKeyboard() },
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
      const updates = await api("getUpdates", { offset, timeout: 30, allowed_updates: ["message", "callback_query"] }, fetchImpl);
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
