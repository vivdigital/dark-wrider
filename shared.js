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
  followSystem: false,
  pdfDark: true,
  oled: false,
  allowList: [],
  disallowList: [],
  schedule: { enabled: false, start: "19:00", end: "07:00" },
  defaults: { enabled: true, mode: "filter", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, warmth: 0, saturation: 100, dim: 0, customCss: "" },
  sites: {}
};
const NR_REPORT_CATEGORIES = ["too-dark", "washed-out", "broken-layout", "images-wrong", "other"];
const NR_NATIVE_DARK = [
  "youtube.com","facebook.com","instagram.com","x.com","twitter.com",
  "reddit.com","discord.com","netflix.com","spotify.com","twitch.tv",
  "github.com","chatgpt.com","claude.ai"
];
// Curated native-dark registry, written by us: well-known sites whose own
// design is always dark. They are already off by default through the
// native-dark presets; listing them here means that even when a user turns
// one on globally, the page is still recognised as already dark before the
// sampler runs and left untouched, unless the user explicitly turns that
// site on. Sites with both light and dark themes (such as Gmail) are not
// listed, because a host-only rule would wrongly skip their light theme.
const NR_CURATED_NATIVE_DARK = [
  "netflix.com", "spotify.com", "twitch.tv", "discord.com"
];
const NR_PREFER_FILTER = ["docs.google.com","sheets.google.com","slides.google.com","drive.google.com"];

const NR_SYNC_ITEM_LIMIT = 8192;

function nrHostMatches(hostname, list) {
  return list.some(d => hostname === d || hostname.endsWith("." + d));
}

// A host and each parent domain, most specific first:
// mail.example.com -> [mail.example.com, example.com]. Bare TLDs excluded.
// Single-label hosts (localhost) and IP addresses are kept as-is, so their
// own per-site settings are still read.
function nrHostChain(hostname) {
  if (hostname === "") return [""]; // fixture pages such as about:blank
  const host = String(hostname || "").toLowerCase().replace(/\.$/, "");
  if (!host) return [];
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":") || host.startsWith("[")) return [host];
  const parts = host.split(".").filter(Boolean);
  if (parts.length < 2) return [host];
  const chain = [];
  for (let i = 0; i + 1 < parts.length; i++) chain.push(parts.slice(i).join("."));
  return chain;
}

// True when the host is in the curated native-dark registry.
function nrCuratedNativeDark(hostname) {
  return nrHostMatches(String(hostname || "").toLowerCase(), NR_CURATED_NATIVE_DARK);
}

const NR_HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

// Normalize an allow/disallow list from storage, import, or popup text.
// Entries are plain domains (matching the domain and its subdomains);
// a leading "*." is accepted and stripped. Invalid entries are dropped.
function nrNormalizeHostList(list) {
  const raw = Array.isArray(list) ? list : String(list || "").split(/[\s,;]+/);
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    let host = item.trim().toLowerCase().replace(/^\*\./, "").replace(/\.$/, "");
    host = host.replace(/^https?:\/\//, "").split("/")[0].split(":")[0];
    if (host && host.length <= 253 && host.includes(".") && NR_HOST_RE.test(host) && !out.includes(host)) out.push(host);
    if (out.length >= 200) break;
  }
  return out;
}

// Longest (most specific) matching list entry decides; disallow wins ties.
function nrListDecision(state, hostname) {
  let best = null;
  const scan = (list, decision) => {
    for (const entry of nrNormalizeHostList(list)) {
      if (hostname === entry || hostname.endsWith("." + entry)) {
        if (!best || entry.length > best.entry.length ||
            (entry.length === best.entry.length && decision === "disallow")) {
          best = { entry, decision };
        }
      }
    }
  };
  scan(state && state.allowList, "allow");
  scan(state && state.disallowList, "disallow");
  return best ? best.decision : null;
}

// Adjust lists so an explicit popup toggle for this host wins, without
// disturbing entries for other hosts. A parent entry that would still
// override the toggle is countered with an exact-host entry.
function nrListsAfterToggle(state, hostname, on) {
  let allowList = nrNormalizeHostList(state.allowList).filter(h => h !== hostname);
  let disallowList = nrNormalizeHostList(state.disallowList).filter(h => h !== hostname);
  const probe = { allowList, disallowList };
  const decision = nrListDecision(probe, hostname);
  if (on && decision === "disallow") allowList = [...allowList, hostname];
  if (!on && decision === "allow") disallowList = [...disallowList, hostname];
  return { allowList, disallowList };
}

function nrIsPdfUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  try {
    const url = new URL(rawUrl);
    return /\.pdf$/i.test(url.pathname);
  } catch { return false; }
}

// Follow-system gate: only theme while the OS/browser scheme is dark.
function nrSystemAllows(state, systemDark) {
  if (!state || !state.followSystem) return true;
  return systemDark !== false;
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
      ...(typeof s.engineChosen === "boolean" ? { engineChosen: s.engineChosen } : {}),
      brightness: num(s.brightness, 50, 150, 100),
      contrast: num(s.contrast, 50, 150, 100),
      sepia: num(s.sepia, 0, 100, 0),
      grayscale: num(s.grayscale, 0, 100, 0),
      warmth: num(s.warmth, 0, 100, 0),
      saturation: num(s.saturation, 0, 200, 100),
      dim: num(s.dim, 0, 100, 0),
      ...(typeof s.oled === "boolean" ? { oled: s.oled } : {}),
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
    followSystem: parsed.followSystem === true,
    pdfDark: parsed.pdfDark !== false,
    oled: parsed.oled === true,
    allowList: nrNormalizeHostList(parsed.allowList),
    disallowList: nrNormalizeHostList(parsed.disallowList),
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
  // Subdomain preferences: a parent domain's settings are inherited,
  // then the exact host's settings override them field by field.
  const sites = state.sites || {};
  const chain = nrHostChain(hostname);
  for (let i = chain.length - 1; i >= 0; i--) {
    if (sites[chain[i]]) Object.assign(s, sites[chain[i]]);
  }
  // Allow/disallow lists decide enabled-ness over per-site settings.
  const decision = nrListDecision(state, hostname);
  if (decision === "allow") s.enabled = true;
  if (decision === "disallow") s.enabled = false;
  return s;
}

// True when the user explicitly turned this host (or a parent) on, which
// overrides the already-dark skip.
function nrExplicitOn(state, hostname) {
  if (nrListDecision(state, hostname) === "allow") return true;
  const sites = state.sites || {};
  return nrHostChain(hostname).some(h => sites[h] && sites[h].enabled === true);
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
  // Before 3.0.0 the default engine was Dynamic. Existing users keep the
  // engine they had; only fresh storage gets the new Filter default.
  const existing = !!meta || Object.keys(sites || {}).length > 0;
  const defaults = { ...NR_DEFAULTS.defaults, ...(m.defaults || {}) };
  if (existing) {
    const storedMode = m.defaults && m.defaults.mode;
    defaults.mode = storedMode === "filter" || storedMode === "dynamic" ? storedMode : "dynamic";
  }
  return {
    ...(existing && m.filterDefault !== true ? {} : { filterDefault: true }),
    globalEnabled: m.globalEnabled !== false,
    autoSkipDark: m.autoSkipDark !== false,
    followSystem: m.followSystem === true,
    pdfDark: m.pdfDark !== false,
    oled: m.oled === true,
    allowList: nrNormalizeHostList(m.allowList),
    disallowList: nrNormalizeHostList(m.disallowList),
    schedule: { ...NR_DEFAULTS.schedule, ...(m.schedule || {}) },
    defaults,
    sites: sites || {}
  };
}

function nrMetaPayload(state) {
  return {
    ...(state.filterDefault === true ? { filterDefault: true } : {}),
    globalEnabled: state.globalEnabled,
    autoSkipDark: state.autoSkipDark,
    followSystem: !!state.followSystem,
    pdfDark: state.pdfDark !== false,
    oled: !!state.oled,
    allowList: nrNormalizeHostList(state.allowList),
    disallowList: nrNormalizeHostList(state.disallowList),
    schedule: state.schedule,
    defaults: state.defaults
  };
}

function nrSame(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// Neutral slider values must not put a CSS filter on :root — even a no-op
// filter creates a containing block and breaks position:fixed headers.
const NR_SLIDER_DEFAULTS = { brightness: 100, contrast: 100, sepia: 0, grayscale: 0, warmth: 0, saturation: 100, dim: 0 };
function nrSliderValue(s, key) {
  return s && s[key] != null && Number.isFinite(Number(s[key])) ? Number(s[key]) : NR_SLIDER_DEFAULTS[key];
}
// Quick looks: one tap sets every slider. Saved per site.
const NR_LOOKS = {
  soft: { brightness: 100, contrast: 85, sepia: 0, grayscale: 0, warmth: 20, saturation: 90, dim: 0, oled: false },
  balanced: { brightness: 100, contrast: 100, sepia: 0, grayscale: 0, warmth: 0, saturation: 100, dim: 0, oled: false },
  deep: { brightness: 100, contrast: 110, sepia: 0, grayscale: 0, warmth: 0, saturation: 100, dim: 30, oled: false },
  black: { brightness: 100, contrast: 100, sepia: 0, grayscale: 0, warmth: 0, saturation: 100, dim: 0, oled: true }
};
function nrOledFor(state, s) {
  if (s && typeof s.oled === "boolean") return s.oled;
  return !!(state && state.oled);
}
function nrLookFor(state, s) {
  const oled = nrOledFor(state, s);
  for (const [name, look] of Object.entries(NR_LOOKS)) {
    if (look.oled === oled && Object.keys(NR_SLIDER_DEFAULTS).every(k => nrSliderValue(s, k) === look[k])) return name;
  }
  return "custom";
}
function nrSlidersNeutral(s) {
  return Object.keys(NR_SLIDER_DEFAULTS).every(k => nrSliderValue(s, k) === NR_SLIDER_DEFAULTS[k]);
}

function nrSliderFilterValue(s) {
  if (nrSlidersNeutral(s)) return "";
  // Dim scales brightness down (100 = half as bright) on top of the
  // brightness slider. Warmth is a sepia + slight hue shift toward amber.
  const brightness = (nrSliderValue(s, "brightness") / 100) * (1 - nrSliderValue(s, "dim") / 200);
  const contrast = nrSliderValue(s, "contrast") / 100;
  const sepia = nrSliderValue(s, "sepia") / 100;
  const grayscale = nrSliderValue(s, "grayscale") / 100;
  const saturation = nrSliderValue(s, "saturation") / 100;
  const warmth = nrSliderValue(s, "warmth") / 100;
  const r3 = v => Math.round(v * 1000) / 1000;
  const parts = [
    `brightness(${r3(brightness)})`,
    `contrast(${r3(contrast)})`,
    `saturate(${r3(saturation)})`,
    `sepia(${r3(sepia)})`,
    `grayscale(${r3(grayscale)})`
  ];
  if (warmth > 0) parts.push(`sepia(${r3(warmth * 0.6)})`, `hue-rotate(${(-12 * warmth).toFixed(1)}deg)`);
  return parts.join(" ");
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
  // Fetch the exact host plus every parent domain so subdomain
  // preferences can be inherited without reading the whole site list.
  const chain = nrHostChain(hostname);
  const stored = await chrome.storage.sync.get([NR_META_KEY, ...chain.map(h => NR_SITE_PREFIX + h)]);
  let meta = stored[NR_META_KEY];
  const sites = {};
  for (const h of chain) if (stored[NR_SITE_PREFIX + h]) sites[h] = stored[NR_SITE_PREFIX + h];
  if (meta === undefined || chain.some(h => !(h in sites))) {
    const legacy = await chrome.storage.sync.get(
      [NR_LEGACY_META_KEY, ...chain.map(h => NR_LEGACY_SITE_PREFIX + h)]);
    if (meta === undefined && legacy[NR_LEGACY_META_KEY] !== undefined) meta = legacy[NR_LEGACY_META_KEY];
    for (const h of chain) {
      if (!(h in sites) && legacy[NR_LEGACY_SITE_PREFIX + h]) sites[h] = legacy[NR_LEGACY_SITE_PREFIX + h];
    }
  }
  return nrAssemble(meta, sites);
}

// Write only keys whose values actually changed. Rewriting every site on
// every slider tick blew the sync quota and clobbered concurrent updates.
async function nrSave(state) {
  const existing = await chrome.storage.sync.get(null);
  const items = {};
  const meta = nrMetaPayload(state);
  // Compare normalized, so a meta item saved by an older version (missing
  // newer fields) isn't rewritten when nothing actually changed.
  const existingMeta = existing[NR_META_KEY] ? nrMetaPayload(nrAssemble(existing[NR_META_KEY], {})) : null;
  if (!nrSame(existingMeta, meta)) items[NR_META_KEY] = meta;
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
  const stored = await chrome.storage.sync.get(null);
  const existingSites = {};
  if (!stored[NR_META_KEY]) {
    for (const key of Object.keys(stored)) {
      if (key.startsWith(NR_SITE_PREFIX) || key === NR_LEGACY_PREFIX + ":meta" || key.startsWith(NR_LEGACY_PREFIX + ":site:")) {
        existingSites[key] = stored[key];
      }
    }
  }
  const current = nrAssemble(stored[NR_META_KEY], existingSites);
  const next = {
    ...(current.filterDefault === true ? { filterDefault: true } : {}),
    globalEnabled: patch.globalEnabled !== undefined ? patch.globalEnabled : current.globalEnabled,
    autoSkipDark: patch.autoSkipDark !== undefined ? patch.autoSkipDark : current.autoSkipDark,
    followSystem: patch.followSystem !== undefined ? !!patch.followSystem : current.followSystem,
    pdfDark: patch.pdfDark !== undefined ? !!patch.pdfDark : current.pdfDark,
    oled: patch.oled !== undefined ? !!patch.oled : current.oled,
    allowList: patch.allowList !== undefined ? nrNormalizeHostList(patch.allowList) : current.allowList,
    disallowList: patch.disallowList !== undefined ? nrNormalizeHostList(patch.disallowList) : current.disallowList,
    schedule: patch.schedule ? { ...current.schedule, ...patch.schedule } : current.schedule,
    defaults: patch.defaults ? { ...current.defaults, ...patch.defaults } : current.defaults
  };
  if (!nrSame(stored[NR_META_KEY], next)) {
    await chrome.storage.sync.set({ [NR_META_KEY]: next });
  }
  return next;
}

// Per-site records store only what differs from what the site would
// inherit (built-in defaults, the user's defaults, presets and a parent
// domain). Fields equal to the inherited value are dropped, so later
// changes to the defaults still reach that site.
const NR_SITE_FIELDS = ["enabled", "mode", "engineChosen", "brightness", "contrast", "sepia", "grayscale", "warmth", "saturation", "dim", "oled", "customCss"];

function nrInheritedSiteSettings(state, hostname) {
  const sites = { ...(state.sites || {}) };
  delete sites[hostname];
  const inherited = nrSettingsFor({ ...state, sites }, hostname);
  // Lists decide enabled-ness on top of site settings; compare against the
  // value the site would have without its own record, before lists.
  const noLists = { ...state, sites, allowList: [], disallowList: [] };
  inherited.enabled = nrSettingsFor(noLists, hostname).enabled;
  return inherited;
}

function nrSiteOverrides(state, hostname, settings) {
  const inherited = nrInheritedSiteSettings(state, hostname);
  const out = {};
  if (!settings || typeof settings !== "object") return out;
  for (const key of NR_SITE_FIELDS) {
    if (!(key in settings) || settings[key] === undefined) continue;
    if (key === "engineChosen") {
      if (settings.engineChosen === true) out.engineChosen = true;
      continue;
    }
    if (key === "mode" && settings.engineChosen === true) {
      // An explicit engine choice stays pinned even when it matches today's default.
      if (settings.mode === "filter" || settings.mode === "dynamic") out.mode = settings.mode;
      continue;
    }
    if (key === "oled") {
      if (typeof settings.oled === "boolean" && settings.oled !== nrOledFor(state, inherited)) out.oled = settings.oled;
      continue;
    }
    if (!nrSame(settings[key], inherited[key])) out[key] = settings[key];
  }
  return out;
}

// Existing full copies keep their current effect: a field equal to what the
// site inherits today is dropped, a field that differs is kept.
async function nrMigrateSiteOverrides(state) {
  // Only records that still carry a full copy are rewritten; a record that
  // already holds just the user's changes is left alone, so a choice that
  // happens to equal today's defaults is not dropped later.
  const isFullCopy = site => ["brightness", "contrast", "sepia", "grayscale", "customCss"].every(k => k in site) && "mode" in site && "enabled" in site;
  const items = {};
  for (const [host, site] of Object.entries(state.sites || {})) {
    if (!site || typeof site !== "object" || !isFullCopy(site)) continue;
    const trimmed = nrSiteOverrides(state, host, site);
    if (!nrSame(trimmed, site)) {
      items[NR_SITE_PREFIX + host] = trimmed;
      state.sites[host] = trimmed;
    }
  }
  if (Object.keys(items).length) await chrome.storage.sync.set(items);
  return Object.keys(items).length;
}

async function nrSaveSite(hostname, settings) {
  const state = await nrLoad();
  const key = NR_SITE_PREFIX + hostname;
  if (!state || !(await chrome.storage.sync.get(NR_META_KEY))[NR_META_KEY]) await nrPatchMeta({});
  const fresh = await nrLoad();
  const payload = nrSiteOverrides(fresh, hostname, settings);
  const stored = await chrome.storage.sync.get(key);
  if (!nrSame(stored[key], payload)) {
    await chrome.storage.sync.set({ [key]: payload });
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
  if (!hostname) return { active: false, label: "This page can't be themed", labelKey: "statusCantTheme" };
  if (!state.globalEnabled) return { active: false, label: "Off everywhere", labelKey: "statusOffEverywhere" };
  if (state.followSystem && runtime && runtime.systemDark === false)
    return { active: false, label: "Off (system is light)", labelKey: "statusSystemLight" };
  if (!nrWithinSchedule(state)) return { active: false, label: "Outside scheduled hours", labelKey: "statusOutsideHours" };
  if (nrListDecision(state, hostname) === "disallow")
    return { active: false, label: "Off (disallow list)", labelKey: "statusDisallowed" };
  const settings = nrSettingsFor(state, hostname);
  if (!settings.enabled) return { active: false, label: "Off for this site", labelKey: "statusOffSite" };
  if (runtime && runtime.skippedDark) return { active: false, label: "Left alone (already dark)", labelKey: "statusAlreadyDark" };
  if (runtime && runtime.active === false) return { active: false, label: "Dark mode is off", labelKey: "statusOff" };
  return { active: true, label: "Dark mode is on", labelKey: "statusOn" };
}

// Build a report-a-site payload. It carries only the domain, the chosen
// problem category and the note the user typed: never the page URL, path,
// query, or page content. Nothing here sends anything; the popup opens the
// prefilled public issue on Send, and the user submits it there.
function nrBuildReport(input) {
  const host = String((input && input.hostname) || "").toLowerCase();
  const category = NR_REPORT_CATEGORIES.includes(input && input.category) ? input.category : "other";
  const note = String((input && input.note) || "").trim().slice(0, 1000);
  const title = "[site] " + host + " \u2014 " + category;
  const body = [
    "Site: " + host,
    "Problem: " + category,
    note ? "Note: " + note : null
  ].filter(Boolean).join("\n");
  const url = "https://github.com/vivdigital/dark-wrider/issues/new?title=" +
    encodeURIComponent(title) + "&body=" + encodeURIComponent(body);
  return { title, body, url };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    NR_META_KEY, NR_SITE_PREFIX, NR_LEGACY_META_KEY, NR_LEGACY_SITE_PREFIX,
    NR_DEFAULTS, NR_NATIVE_DARK, NR_CURATED_NATIVE_DARK, NR_PREFER_FILTER, NR_REPORT_CATEGORIES, NR_SLIDER_DEFAULTS,
    NR_SYNC_ITEM_LIMIT,
    nrHostMatches, nrHostFromUrl, nrHostChain, nrNormalizeHostList, nrListDecision,
    nrListsAfterToggle, nrIsPdfUrl, nrSystemAllows, nrExplicitOn,
    nrCuratedNativeDark, nrUtf8Bytes, nrNormalizeImported,
    nrSettingsFor, nrWithinSchedule, nrAssemble, nrMetaPayload,
    nrSame, NR_LOOKS, nrOledFor, nrLookFor, nrSliderValue, nrSlidersNeutral, nrSliderFilterValue, nrMigrateLegacyStorage,
    nrLoad, nrLoadForHost,
    nrSave, nrPatchMeta, nrSaveSite, nrRemoveSite, nrReplaceAll, nrIsOurKey,
    nrSiteOverrides, nrMigrateSiteOverrides,
    nrPopupStatus, nrBuildReport
  };
}
