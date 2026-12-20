#!/usr/bin/env node
// Mock tests for bot.mjs — no network, no real token.
// Run: BOT_TOKEN=test MINI_APP_URL=https://example.com/pdf-kit node test.mjs

process.env.BOT_TOKEN = process.env.BOT_TOKEN || "test-token";
process.env.MINI_APP_URL = process.env.MINI_APP_URL || "https://example.com/pdf-kit";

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
    return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 1 } }) };
  };
}

// 1. /start reply shape
{
  const calls = [];
  await bot.handleUpdate(
    { update_id: 1, message: { message_id: 1, chat: { id: 42 }, from: { id: 7, first_name: "Siddarth" }, text: "/start" } },
    mockFetch(calls)
  );
  const sent = calls.find((c) => c.method === "sendMessage");
  check("start: sends message", Boolean(sent));
  check("start: greets by name", sent?.body.text.includes("Siddarth"));
  const btn = sent?.body.reply_markup?.inline_keyboard?.[0]?.[0];
  check("start: web_app button URL from env", btn?.web_app?.url === "https://example.com/pdf-kit");
}

// 2. /tools lists all tools
{
  const calls = [];
  await bot.handleUpdate(
    { update_id: 2, message: { message_id: 2, chat: { id: 42 }, from: { id: 8 }, text: "/tools" } },
    mockFetch(calls)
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
    mockFetch(calls)
  );
  const sent = calls.find((c) => c.method === "sendMessage");
  check("webapp: replies with result", sent?.body.text.includes("Compress PDF") && sent?.body.text.includes("small.pdf"));
}

// 4. Callback query answers + tools
{
  const calls = [];
  await bot.handleUpdate(
    { update_id: 4, callback_query: { id: "cb1", data: "tools", message: { chat: { id: 42 } } } },
    mockFetch(calls)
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
    mockFetch(calls)
  );
  check("unknown: guides to /tools", calls[0]?.body.text.includes("/tools"));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
