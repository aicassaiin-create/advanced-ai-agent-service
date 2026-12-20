// PDF Kit Mini App <-> Telegram bridge snippet.
//
// Paste this into the Mini App page (after loading
// https://telegram.org/js/telegram-web-app.js). It wires the Mini App to
// Telegram: ready/expand, theme sync, MainButton, haptics, sendData results,
// and closing confirmation. Safe to include outside Telegram too — every
// call is guarded, so the page still works in a normal browser.

(function () {
  const tg = window.Telegram && window.Telegram.WebApp;
  const inTelegram = Boolean(tg && tg.initData !== undefined && tg.platform !== "unknown");

  function applyTheme() {
    if (!inTelegram) return;
    const p = tg.themeParams || {};
    const root = document.documentElement;
    const map = {
      "--tg-bg": p.bg_color,
      "--tg-text": p.text_color,
      "--tg-hint": p.hint_color,
      "--tg-link": p.link_color,
      "--tg-button": p.button_color,
      "--tg-button-text": p.button_text_color,
      "--tg-secondary-bg": p.secondary_bg_color,
    };
    for (const [k, v] of Object.entries(map)) {
      if (v) root.style.setProperty(k, v);
    }
    root.dataset.tgColorScheme = tg.colorScheme || "light";
  }

  if (inTelegram) {
    tg.ready();          // tell Telegram the app is ready to show
    tg.expand();         // use full height
    applyTheme();
    tg.onEvent("themeChanged", applyTheme);
    tg.enableClosingConfirmation(); // warn before accidental close mid-task
  }

  // MainButton helpers -------------------------------------------------------
  function showMainButton(text, onClick) {
    if (!inTelegram) return;
    tg.MainButton.setText(text);
    tg.MainButton.offClick(onClick);
    tg.MainButton.onClick(onClick);
    tg.MainButton.show();
  }
  function hideMainButton() {
    if (inTelegram) tg.MainButton.hide();
  }
  function setMainButtonLoading(loading) {
    if (!inTelegram) return;
    if (loading) tg.MainButton.showProgress(false);
    else tg.MainButton.hideProgress();
  }

  // Haptics ------------------------------------------------------------------
  function haptic(kind) {
    if (!inTelegram || !tg.HapticFeedback) return;
    if (kind === "success") tg.HapticFeedback.notificationOccurred("success");
    else if (kind === "error") tg.HapticFeedback.notificationOccurred("error");
    else tg.HapticFeedback.impactOccurred("light");
  }

  // Report a finished tool run back to the bot --------------------------------
  // The bot receives this as message.web_app_data and replies in chat.
  // NOTE: sendData only works when the Mini App was opened from a
  // keyboard button; from inline/menu buttons it is a no-op in Telegram —
  // the download inside the Mini App still works either way.
  function reportResult(tool, fileName, pages, status) {
    haptic(status === "done" ? "success" : "error");
    if (!inTelegram) return;
    try {
      tg.sendData(JSON.stringify({ tool, fileName, pages, status: status || "done" }));
    } catch (e) {
      /* sendData unavailable from this launch mode — ignore */
    }
  }

  // Pro entitlement (UX gating only) -------------------------------------------
  // The bot appends ?startapp=pro-1-<proUntilEpochSec> (or pro-0) to its
  // web_app buttons; Telegram t.me launches expose the same value as
  // initDataUnsafe.start_param. The page uses it ONLY to show/hide Pro UI.
  // It is NOT proof of payment — anyone can edit a URL. The entitlement in
  // the bot's entitlements.json is the source of truth; real enforcement
  // needs a backend validating Telegram initData (HMAC). See README.
  function readProParam() {
    let raw = "";
    try { raw = new URLSearchParams(location.search).get("startapp") || ""; } catch (e) {}
    if (!raw && inTelegram && tg.initDataUnsafe) raw = tg.initDataUnsafe.start_param || "";
    const m = /^pro-1-(\d+)$/.exec(raw);
    if (m) {
      const untilMs = Number(m[1]) * 1000;
      return { pro: untilMs > Date.now(), proUntil: untilMs };
    }
    return { pro: false, proUntil: null };
  }
  const entitlement = readProParam();

  // Public surface for the Mini App code ---------------------------------------
  window.PdfKitBridge = {
    inTelegram,
    showMainButton,
    hideMainButton,
    setMainButtonLoading,
    haptic,
    reportResult,
    entitlement, // { pro: bool, proUntil: ms|null } — UX gating only, see above
    user: inTelegram && tg.initDataUnsafe ? tg.initDataUnsafe.user || null : null,
    close() { if (inTelegram) tg.close(); },
  };
})();
