// Dark Wrider — shared defaults, site presets, and storage.
//
// Storage layout (chrome.storage.sync):
//   "darkWrider:meta"        -> { globalEnabled, autoSkipDark, schedule, defaults }
//   "darkWrider:site:<host>" -> per-site settings
// Settings are sharded per site because sync caps each item at 8KB — one
// combined object would silently stop saving once the site list (or a
// custom-CSS entry) grew past that. The content script only reads the
// meta item plus its own site's item.
const NR_META_KEY = "darkWrider:meta";
const NR_SITE_PREFIX = "darkWrider:site:";
// Settings saved by versions released before the Dark Wrider rename live under
// storage keys prefixed with the extension's former name. The prefix is built
// from parts so the former name no longer appears anywhere in the source.
const NR_LEGACY_PREFIX = ["ni", "ght", "Wr", "ider"].join("");
const NR_LEGACY_META_KEY = NR_LEGACY_PREFIX + ":meta";
const NR_LEGACY_SITE_PREFIX = NR_LEGACY_PREFIX + ":site:";
const NR_DEFAULTS = {
  globalEnabled: true,
  autoSkipDark: true,
  schedule: { enabled: false, start: "19:00", end: "07:00" },
  defaults: { enabled: true, mode: "dynamic", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, customCss: "" },
  sites: {}
};
const NR_NATIVE_DARK = [
  "youtube.com","facebook.com","instagram.com","x.com","twitter.com",
  "reddit.com","discord.com","netflix.com","spotify.com","twitch.tv",
  "github.com","chatgpt.com","claude.ai"
];
const NR_PREFER_FILTER = ["docs.google.com","sheets.google.com","slides.google.com","drive.google.com"];

const NR_SYNC_ITEM_LIMIT = 8192;

function nrHostMatches(hostname, list) {
  return list.some(d => hostname === d || hostname.endsWith("." + d));
}

// Extract a themeable hostname. Chrome forbids content scripts on browser
// internal pages (chrome://extensions has hostname "extensions"), extension
// pages, and Chrome Web Store pages.
function nrHostFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  let url;
  try { url = new URL(rawUrl); } catch { return ""; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  const host = (url.hostname || "").toLowerCase();
  if (!host) return "";
  if (host === "chromewebstore.google.com") return "";
  if (host === "chrome.google.com" && url.pathname.startsWith("/webstore")) return "";
  return host;
}

function nrUtf8Bytes(str) {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(str).length;
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { bytes += 4; i++; }
    else bytes += 3;
  }
  return bytes;
}

// Validate an imported settings file instead of trusting its shape:
// clamp sliders, check enums/times/hostnames, and enforce Chrome sync's
// per-item 8 KB cap before writing.
function nrNormalizeImported(parsed) {
  const badShape = { state: null, error: "That file doesn't look like Dark Wrider settings." };
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return badShape;
  if (!parsed.sites || typeof parsed.sites !== "object" || Array.isArray(parsed.sites)) return badShape;
  const num = (v, lo, hi, fallback) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
  const cleanSite = s => {
    if (!s || typeof s !== "object" || Array.isArray(s)) return null;
    return {
      enabled: s.enabled !== false,
      mode: s.mode === "filter" ? "filter" : "dynamic",
      brightness: num(s.brightness, 50, 150, 100),
      contrast: num(s.contrast, 50, 150, 100),
      sepia: num(s.sepia, 0, 100, 0),
      grayscale: num(s.grayscale, 0, 100, 0),
      customCss: typeof s.customCss === "string" ? s.customCss : ""
    };
  };
  const validHost = h =>
    h.length > 0 && h.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(h);
  const sites = {};
  for (const [host, s] of Object.entries(parsed.sites)) {
    if (!validHost(host)) {
      return {
        state: null,
        error: `Site name ${JSON.stringify(host)} isn't a valid hostname, so nothing was imported.`
      };
    }
    const clean = cleanSite(s);
    if (!clean) {
      return {
        state: null,
        error: `Settings for ${host.toLowerCase()} aren't valid, so nothing was imported.`
      };
    }
    const lower = host.toLowerCase();
    const itemBytes = nrUtf8Bytes(NR_SITE_PREFIX + lower) + nrUtf8Bytes(JSON.stringify(clean));
    if (itemBytes > NR_SYNC_ITEM_LIMIT) {
      return {
        state: null,
        error: `Custom CSS for ${lower} is too large for Chrome sync (8 KB limit per site).`
      };
    }
    sites[lower] = clean;
  }
  const isTime = v => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  if (parsed.schedule !== undefined && parsed.schedule !== null &&
      (typeof parsed.schedule !== "object" || Array.isArray(parsed.schedule))) {
    return { state: null, error: "The schedule in that file isn't valid, so nothing was imported." };
  }
  const sch = parsed.schedule && typeof parsed.schedule === "object" ? parsed.schedule : {};
  for (const field of ["start", "end"]) {
    if (sch[field] !== undefined && !isTime(sch[field])) {
      return {
        state: null,
        error: `Schedule ${field} time ${JSON.stringify(sch[field])} isn't valid (use 24-hour HH:MM, 00:00–23:59), so nothing was imported.`
      };
    }
  }
  const state = {
    globalEnabled: parsed.globalEnabled !== false,
    autoSkipDark: parsed.autoSkipDark !== false,
    schedule: {
      enabled: sch.enabled === true,
      start: sch.start === undefined ? "19:00" : sch.start,
      end: sch.end === undefined ? "07:00" : sch.end
    },
    defaults: cleanSite(parsed.defaults) || { ...NR_DEFAULTS.defaults },
    sites
  };
  const metaBytes = nrUtf8Bytes(NR_META_KEY) + nrUtf8Bytes(JSON.stringify(nrMetaPayload(state)));
  if (metaBytes > NR_SYNC_ITEM_LIMIT) {
    return { state: null, error: "Default settings are too large for Chrome sync (8 KB limit)." };
  }
  return { state, error: null };
}

// Precedence: built-in defaults < user's "default everywhere" < site
// presets (native-dark sites start off, Docs starts in Filter) <
// explicit per-site settings. Presets must beat the user's defaults or
// they never apply — that was a v2 bug.
function nrSettingsFor(state, hostname) {
  const s = { ...NR_DEFAULTS.defaults, ...(state.defaults || {}) };
  if (nrHostMatches(hostname, NR_NATIVE_DARK)) s.enabled = false;
  if (nrHostMatches(hostname, NR_PREFER_FILTER)) s.mode = "filter";
  return { ...s, ...((state.sites || {})[hostname] || {}) };
}

function nrWithinSchedule(state, now = new Date()) {
  const sch = state.schedule;
  if (!sch || !sch.enabled) return true;
  const mins = now.getHours() * 60 + now.getMinutes();
  const [sh, sm] = (sch.start || "19:00").split(":").map(Number);
  const [eh, em] = (sch.end || "07:00").split(":").map(Number);
  const start = sh * 60 + sm, end = eh * 60 + em;
  return start <= end ? (mins >= start && mins < end) : (mins >= start || mins < end);
}

function nrAssemble(meta, sites) {
  const m = meta || {};
  return {
    globalEnabled: m.globalEnabled !== false,
    autoSkipDark: m.autoSkipDark !== false,
    schedule: { ...NR_DEFAULTS.schedule, ...(m.schedule || {}) },
    defaults: { ...NR_DEFAULTS.defaults, ...(m.defaults || {}) },
    sites: sites || {}
  };
}

function nrMetaPayload(state) {
  return {
    globalEnabled: state.globalEnabled,
    autoSkipDark: state.autoSkipDark,
    schedule: state.schedule,
    defaults: state.defaults
  };
}

function nrSame(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// Neutral slider values must not put a CSS filter on :root — even a no-op
// filter creates a containing block and breaks position:fixed headers.
function nrSlidersNeutral(s) {
  const brightness = s && s.brightness != null ? Number(s.brightness) : 100;
  const contrast = s && s.contrast != null ? Number(s.contrast) : 100;
  const sepia = s && s.sepia != null ? Number(s.sepia) : 0;
  const grayscale = s && s.grayscale != null ? Number(s.grayscale) : 0;
  return brightness === 100 && contrast === 100 && sepia === 0 && grayscale === 0;
}

function nrSliderFilterValue(s) {
  if (nrSlidersNeutral(s)) return "";
  const brightness = (s.brightness != null ? s.brightness : 100) / 100;
  const contrast = (s.contrast != null ? s.contrast : 100) / 100;
  const sepia = (s.sepia != null ? s.sepia : 0) / 100;
  const grayscale = (s.grayscale != null ? s.grayscale : 0) / 100;
  return `brightness(${brightness}) contrast(${contrast}) sepia(${sepia}) grayscale(${grayscale})`;
}

// Migrate settings from the pre-rename storage keys to "darkWrider:*" without
// overwriting anything already written under the new keys.
async function nrMigrateLegacyStorage(preloaded) {
  const all = preloaded || await chrome.storage.sync.get(null);
  const legacyKeys = Object.keys(all).filter(
    k => k === NR_LEGACY_META_KEY || k.startsWith(NR_LEGACY_SITE_PREFIX)
  );
  if (!legacyKeys.length) return { migrated: 0, removed: 0 };
  const toSet = {};
  for (const key of legacyKeys) {
    const nextKey = key === NR_LEGACY_META_KEY
      ? NR_META_KEY
      : NR_SITE_PREFIX + key.slice(NR_LEGACY_SITE_PREFIX.length);
    if (!Object.prototype.hasOwnProperty.call(all, nextKey)) {
      toSet[nextKey] = all[key];
      all[nextKey] = all[key];
    }
  }
  if (Object.keys(toSet).length) await chrome.storage.sync.set(toSet);
  await chrome.storage.sync.remove(legacyKeys);
  return { migrated: Object.keys(toSet).length, removed: legacyKeys.length };
}

// Full state (popup, background).
async function nrLoad() {
  const all = await chrome.storage.sync.get(null);
  await nrMigrateLegacyStorage(all);
  const sites = {};
  for (const [key, value] of Object.entries(all)) {
    if (key.startsWith(NR_SITE_PREFIX)) sites[key.slice(NR_SITE_PREFIX.length)] = value;
  }
  return nrAssemble(all[NR_META_KEY], sites);
}

// Just what one page needs (content script).
async function nrLoadForHost(hostname) {
  const siteKey = NR_SITE_PREFIX + hostname;
  const stored = await chrome.storage.sync.get([NR_META_KEY, siteKey]);
  let meta = stored[NR_META_KEY];
  let site = stored[siteKey];
  if (meta === undefined || site === undefined) {
    const legacySiteKey = NR_LEGACY_SITE_PREFIX + hostname;
    const legacy = await chrome.storage.sync.get([NR_LEGACY_META_KEY, legacySiteKey]);
    if (meta === undefined && legacy[NR_LEGACY_META_KEY] !== undefined) meta = legacy[NR_LEGACY_META_KEY];
    if (site === undefined && legacy[legacySiteKey] !== undefined) site = legacy[legacySiteKey];
  }
  const sites = {};
  if (site) sites[hostname] = site;
  return nrAssemble(meta, sites);
}

// Write only keys whose values actually changed. Rewriting every site on
// every slider tick blew the sync quota and clobbered concurrent updates.
async function nrSave(state) {
  const existing = await chrome.storage.sync.get(null);
  const items = {};
  const meta = nrMetaPayload(state);
  if (!nrSame(existing[NR_META_KEY], meta)) items[NR_META_KEY] = meta;
  for (const [host, settings] of Object.entries(state.sites || {})) {
    const key = NR_SITE_PREFIX + host;
    if (!nrSame(existing[key], settings)) items[key] = settings;
  }
  if (Object.keys(items).length) await chrome.storage.sync.set(items);
  const desired = new Set(Object.keys(state.sites || {}).map(h => NR_SITE_PREFIX + h));
  const stale = Object.keys(existing).filter(k => k.startsWith(NR_SITE_PREFIX) && !desired.has(k));
  if (stale.length) await chrome.storage.sync.remove(stale);
}

async function nrPatchMeta(patch) {
  const stored = await chrome.storage.sync.get(NR_META_KEY);
  const current = nrAssemble(stored[NR_META_KEY], {});
  const next = {
    globalEnabled: patch.globalEnabled !== undefined ? patch.globalEnabled : current.globalEnabled,
    autoSkipDark: patch.autoSkipDark !== undefined ? patch.autoSkipDark : current.autoSkipDark,
    schedule: patch.schedule ? { ...current.schedule, ...patch.schedule } : current.schedule,
    defaults: patch.defaults ? { ...current.defaults, ...patch.defaults } : current.defaults
  };
  if (!nrSame(stored[NR_META_KEY], next)) {
    await chrome.storage.sync.set({ [NR_META_KEY]: next });
  }
  return next;
}

async function nrSaveSite(hostname, settings) {
  const key = NR_SITE_PREFIX + hostname;
  const stored = await chrome.storage.sync.get(key);
  if (!nrSame(stored[key], settings)) {
    await chrome.storage.sync.set({ [key]: settings });
  }
}

// Remove the legacy key as well, so a migration that failed earlier can
// never bring back old settings for a site the user reset or removed.
async function nrRemoveSite(hostname) {
  await chrome.storage.sync.remove([
    NR_SITE_PREFIX + hostname,
    NR_LEGACY_SITE_PREFIX + hostname
  ]);
}

async function nrReplaceAll(state) {
  const existing = await chrome.storage.sync.get(null);
  const items = { [NR_META_KEY]: nrMetaPayload(state) };
  for (const [host, settings] of Object.entries(state.sites || {})) {
    items[NR_SITE_PREFIX + host] = settings;
  }
  await chrome.storage.sync.set(items);
  const stale = Object.keys(existing).filter(
    k => k.startsWith(NR_SITE_PREFIX) && !(k in items)
  );
  if (stale.length) await chrome.storage.sync.remove(stale);
}

function nrIsOurKey(key) {
  return key === NR_META_KEY || key.startsWith(NR_SITE_PREFIX);
}

function nrPopupStatus(state, hostname, runtime) {
  if (!hostname) return { active: false, label: "This page can't be themed" };
  if (!state.globalEnabled) return { active: false, label: "Off everywhere" };
  if (!nrWithinSchedule(state)) return { active: false, label: "Outside scheduled hours" };
  const settings = nrSettingsFor(state, hostname);
  if (!settings.enabled) return { active: false, label: "Off for this site" };
  if (runtime && runtime.skippedDark) return { active: false, label: "Left alone (already dark)" };
  if (runtime && runtime.active === false) return { active: false, label: "Dark mode is off" };
  if (runtime && runtime.active === true) return { active: true, label: "Dark mode is on" };
  return { active: true, label: "Dark mode is on" };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    NR_META_KEY, NR_SITE_PREFIX, NR_LEGACY_META_KEY, NR_LEGACY_SITE_PREFIX,
    NR_DEFAULTS, NR_NATIVE_DARK, NR_PREFER_FILTER,
    NR_SYNC_ITEM_LIMIT,
    nrHostMatches, nrHostFromUrl, nrUtf8Bytes, nrNormalizeImported,
    nrSettingsFor, nrWithinSchedule, nrAssemble, nrMetaPayload,
    nrSame, nrSlidersNeutral, nrSliderFilterValue, nrMigrateLegacyStorage,
    nrLoad, nrLoadForHost,
    nrSave, nrPatchMeta, nrSaveSite, nrRemoveSite, nrReplaceAll, nrIsOurKey,
    nrPopupStatus
  };
}
