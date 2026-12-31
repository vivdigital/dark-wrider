// Dark Wrider background: shortcuts, first-run defaults, toolbar icon state.
importScripts("shared.js");

chrome.runtime.onInstalled.addListener(async (details) => {
  await chrome.action.setBadgeText({ text: "" }).catch(() => {});
  await nrMigrateLegacyStorage().catch(() => {});
  await nrMigrateSiteOverrides(await nrLoad()).catch(() => {});
  const stored = await chrome.storage.sync.get(null);
  if (!stored[NR_META_KEY]) {
    const existing = await nrLoad();
    const hadSiteData = Object.keys(existing.sites || {}).length > 0;
    const upgraded = !!details && details.reason === "update";
    if (hadSiteData || upgraded) {
      // Earlier versions defaulted to Dynamic, even if no metadata was saved.
      await nrPatchMeta(nrMetaPayload({
        ...NR_DEFAULTS,
        defaults: { ...NR_DEFAULTS.defaults, mode: "dynamic" }
      }));
      // nrPatchMeta marks genuinely empty storage as a new installation.
      const saved = await chrome.storage.sync.get(NR_META_KEY);
      const meta = { ...saved[NR_META_KEY] };
      delete meta.filterDefault;
      await chrome.storage.sync.set({ [NR_META_KEY]: meta });
    } else {
      await nrPatchMeta(nrMetaPayload(NR_DEFAULTS));
    }
  }
});

// Read stylesheets that the page itself cannot expose to its content script.
// Only the CSS URL of an existing page stylesheet is requested; no page data.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== "dw-fetch-css") return;
  (async () => {
    try {
      const url = new URL(msg.url);
      if (!sender || !sender.tab || (url.protocol !== "https:" && url.protocol !== "http:")) {
        sendResponse({ text: null });
        return;
      }
      const response = await fetch(url.href, { credentials: "omit", cache: "force-cache" });
      if (!response.ok) throw new Error("stylesheet unavailable");
      const text = await response.text();
      sendResponse({ text: text.length <= 3000000 ? text : null });
    } catch {
      sendResponse({ text: null });
    }
  })();
  return true;
});

async function activeHostname() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url) return null;
  return { tab, hostname: nrHostFromUrl(tab.url) };
}

chrome.commands.onCommand.addListener(async (command) => {
  try {
    const state = await nrLoad();
    if (command === "toggle-global") {
      await nrPatchMeta({ globalEnabled: !state.globalEnabled });
      return;
    }
    if (command !== "toggle-site") return;
    const found = await activeHostname();
    if (!found || !found.hostname) return;
    const current = nrSettingsFor(state, found.hostname);
    const on = !current.enabled;
    // Same rule as the popup toggle: an explicit shortcut toggle wins over
    // an allow/never-theme list entry for a parent domain.
    const lists = nrListsAfterToggle(state, found.hostname, on);
    if (JSON.stringify(lists.allowList) !== JSON.stringify(nrNormalizeHostList(state.allowList)) ||
        JSON.stringify(lists.disallowList) !== JSON.stringify(nrNormalizeHostList(state.disallowList))) {
      await nrPatchMeta(lists);
    }
    await nrSaveSite(found.hostname, { ...current, enabled: on });
  } catch { /* sync quota or transient storage error */ }
});

// The toolbar icon shows whether the current tab's site is themed: the
// bright icon when it is active, the dimmed icon when it is off. The
// badge text always stays empty so nothing covers the icon. The content
// script reports the real state (it knows about schedule and
// already-dark skips); we cache and query it before falling back to
// storage so tab updates don't show the bright icon on a skipped-dark page.
const ACTIVE_ICON_PATHS = { 16: "icons/icon16.png", 32: "icons/icon32.png" };
const INACTIVE_ICON_PATHS = { 16: "icons/icon16-off.png", 32: "icons/icon32-off.png" };

const tabStates = new Map();

async function setBadge(tabId, on) {
  try {
    await chrome.action.setBadgeText({ tabId, text: "" });
    await chrome.action.setIcon({ tabId, path: on ? ACTIVE_ICON_PATHS : INACTIVE_ICON_PATHS });
  } catch { /* internal page */ }
}
async function updateBadge(tabId, url, { preferStorage = false } = {}) {
  const hostname = nrHostFromUrl(url);
  if (!hostname) {
    tabStates.delete(tabId);
    await setBadge(tabId, false);
    return;
  }
  if (!preferStorage) {
    try {
      const live = await chrome.tabs.sendMessage(tabId, { type: "dw-get-state" });
      if (live && typeof live.active === "boolean") {
        tabStates.set(tabId, { active: live.active, url });
        await setBadge(tabId, live.active);
        return;
      }
    } catch { /* no content script on this tab yet */ }
    const cached = tabStates.get(tabId);
    if (cached && cached.url === url) {
      await setBadge(tabId, cached.active);
      return;
    }
  }
  try {
    const state = await nrLoadForHost(hostname);
    const s = nrSettingsFor(state, hostname);
    await setBadge(tabId, state.globalEnabled && s.enabled && nrWithinSchedule(state));
  } catch { /* internal page */ }
}
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg && msg.type === "dw-state" && sender.tab && sender.tab.id != null) {
    const active = !!msg.active;
    tabStates.set(sender.tab.id, { active, url: sender.tab.url || "" });
    setBadge(sender.tab.id, active);
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  tabStates.delete(tabId);
});
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab && tab.url) updateBadge(tabId, tab.url);
});
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url) {
    const cached = tabStates.get(tabId);
    if (cached && cached.url !== info.url) tabStates.delete(tabId);
  }
  if (info.status === "complete" && tab.url) updateBadge(tabId, tab.url);
});
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "sync" || !Object.keys(changes).some(nrIsOurKey)) return;
  const found = await activeHostname();
  if (!found) return;
  if (!found.hostname) { await setBadge(found.tab.id, false); return; }
  if (!changes[NR_META_KEY] && !nrHostChain(found.hostname).some(h => changes[NR_SITE_PREFIX + h])) return;
  // Ask the live content script first (storage is only a fallback when the
  // tab can't be reached), so a page skipped as already dark never flashes the bright icon.
  updateBadge(found.tab.id, found.tab.url);
});
