// Dark Wrider popup v2.4.11 — slider saves are debounced so dragging a slider
// doesn't hammer storage (and the page) on every tick.
const $ = id => document.getElementById(id);
let state, hostname = "", settings, tabId = null, tabUrl = "";
let saveTimer = null;
let runtimeState = null;
let cssDirty = false;

function cancelPendingSave() {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
}

const SITE_NOTES = [
  [/youtube\.com$/, "YouTube has its own dark mode (profile menu → Appearance), so Dark Wrider starts off here."],
  [/facebook\.com$/, "Facebook has its own dark mode, so Dark Wrider starts off here."],
  [/docs\.google\.com$/, "Google Docs paints the page on a canvas, so Filter mode works best here. Photos inside a doc may look inverted."],
  [/mail\.google\.com$/, "Gmail runs in lite mode for speed. It also has built-in dark themes under Settings → Themes."],
  [/amazon\./, "Product photos are left untouched in Dynamic mode."],
];

const SLIDER_KEYS = ["brightness", "contrast", "sepia", "grayscale", "warmth", "saturation", "dim"];
function msg(key, fallback) {
  try {
    const m = chrome.i18n && chrome.i18n.getMessage(key);
    if (m) return m;
  } catch {}
  return fallback;
}
function applyI18n() {
  if (!document.querySelectorAll) return;
  document.querySelectorAll("[data-i18n]").forEach(el => {
    const m = msg(el.dataset.i18n, "");
    if (m) el.textContent = m;
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach(el => {
    const m = msg(el.dataset.i18nPlaceholder, "");
    if (m) el.placeholder = m;
  });
}

const FINE_TUNE_KEY = "darkWrider:fineTuneOpen";
function bindFineTune() {
  const box = $("fine-tune");
  if (!box || !box.addEventListener || !chrome.storage || !chrome.storage.local) return;
  const local = chrome.storage.local;
  let touched = false;
  const summary = box.querySelector ? box.querySelector("summary") : null;
  if (summary) {
    summary.addEventListener("click", () => { touched = true; });
    summary.addEventListener("keydown", e => {
      if (e.key === "Enter" || e.key === " ") touched = true;
    });
  }
  box.addEventListener("toggle", () => {
    if (!touched || !local.set) return;
    try { Promise.resolve(local.set({ [FINE_TUNE_KEY]: !!box.open })).catch(() => {}); } catch {}
  });
  Promise.resolve()
    .then(() => local.get(FINE_TUNE_KEY))
    .then(data => {
      if (!touched && data && data[FINE_TUNE_KEY] === true) box.open = true;
    })
    .catch(() => {});
}

async function init() {
  applyI18n();
  state = await nrLoad();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab && tab.id != null ? tab.id : null;
  tabUrl = (tab && tab.url) || "";
  hostname = nrHostFromUrl(tabUrl);
  settings = nrSettingsFor(state, hostname);
  await refreshRuntime();
  refreshUI();
  bind();
  bindTabs();
  watchAppliedState();
  watchStorageChanges();

  // Gentle review invitation: counts this open as one genuine use and shows
  // the prompt only after 3+ days and 5+ uses (never again once dismissed or rated).
  if (typeof WriderReviewPrompt !== "undefined") {
    WriderReviewPrompt.maybeShow({ extensionName: "Dark Wrider", publishedId: "igomcdeeedmlafbdinnpaagandckjnod" }).catch(() => {});
  }
}

// Each query gets a sequence number so a slow, older answer can't overwrite a newer one.
let runtimeSeq = 0;
async function refreshRuntime() {
  const seq = ++runtimeSeq;
  if (tabId == null) { runtimeState = null; return; }
  let next = null;
  try {
    // Ask the top frame only. Without frameId the message goes to every frame,
    // and in Filter mode embedded frames are deliberately left unthemed, so a
    // subframe's "inactive" answer could win and show "Dark mode is off".
    next = await chrome.tabs.sendMessage(tabId, { type: "dw-get-state" }, { frameId: 0 });
  } catch {
    next = null;
  }
  if (seq !== runtimeSeq) return;
  runtimeState = next || null;
}

// The popup asks the page for its state right after saving, but the content
// script applies a storage change asynchronously, so that answer can still
// describe the previous state (e.g. toggling a site off and back on left the
// status line at "Dark mode is off" while the toggle and page were on).
// The content script reports "dw-state" once it has applied a change; re-read
// the page state then so the status line matches what is applied.
function watchAppliedState() {
  if (!chrome.runtime || !chrome.runtime.onMessage) return;
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!msg || msg.type !== "dw-state") return;
    if (sender && sender.tab && tabId != null && sender.tab.id !== tabId) return;
    refreshRuntime().then(refreshUI).catch(() => {});
  });
}

// Settings can also change outside this popup (keyboard shortcuts, another
// window). Reload stored settings, then the page state, and re-render.
function watchStorageChanges() {
  if (!chrome.storage || !chrome.storage.onChanged) return;
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== "sync" || !Object.keys(changes).some(nrIsOurKey)) return;
    if (saveTimer) return; // a debounced slider save is pending; don't clobber it
    try {
      state = await nrLoad();
      settings = nrSettingsFor(state, hostname);
      await refreshRuntime();
      refreshUI();
    } catch {}
  });
}

function refreshUI() {
  $("site-name").textContent = hostname || "This page can't be themed";
  $("site-enabled").checked = !!settings.enabled;
  $("site-enabled").disabled = !hostname;
  $("global-enabled").checked = state.globalEnabled;
  $("auto-skip").checked = state.autoSkipDark;
  if ($("follow-system")) $("follow-system").checked = !!state.followSystem;
  if ($("pdf-dark")) $("pdf-dark").checked = state.pdfDark !== false;
  if ($("oled")) $("oled").checked = !!state.oled;
  if ($("custom-css-site")) { $("custom-css-site").textContent = hostname; $("custom-css-site").hidden = !hostname; }
  if ($("allow-list") && document.activeElement !== $("allow-list"))
    $("allow-list").value = (state.allowList || []).join("\n");
  if ($("disallow-list") && document.activeElement !== $("disallow-list"))
    $("disallow-list").value = (state.disallowList || []).join("\n");
  $("schedule-enabled").checked = state.schedule.enabled;
  $("schedule-start").value = state.schedule.start;
  $("schedule-end").value = state.schedule.end;
  if (!cssDirty && document.activeElement !== $("custom-css")) {
    $("custom-css").value = settings.customCss || "";
  }
  const note = SITE_NOTES.find(([re]) => re.test(hostname));
  $("site-note").hidden = !note;
  if (note) $("site-note").textContent = note[1];
  if (nrIsPdfUrl(tabUrl)) {
    $("site-note").hidden = false;
    $("site-note").textContent = "PDFs embedded in pages are darkened. Chrome's built-in PDF viewer can't be themed by extensions, so a bare PDF tab stays as-is.";
  }
  const status = nrPopupStatus(state, hostname, runtimeState);
  // Non-themeable pages already say "This page can't be themed" in #site-name; don't repeat it below.
  const duplicate = !hostname && status.label === $("site-name").textContent;
  $("site-status").textContent = duplicate ? "" : msg(status.labelKey, status.label);
  $("site-status").hidden = duplicate;
  $("site-status").classList.toggle("on", !!status.active);
  renderControls();
  renderSiteList();
}

function showNote(text) {
  const inSettings = !!($("tab-settings") && $("tab-settings").hidden === false);
  const inSites = !!($("tab-sites") && $("tab-sites").hidden === false);
  let target = "site-note";
  if (inSettings && $("settings-note")) target = "settings-note";
  if (inSites && $("footer-note")) target = "footer-note";
  for (const id of ["settings-note", "footer-note"]) if ($(id)) $(id).hidden = true;
  if (target !== "site-note") $("site-note").hidden = true;
  $(target).textContent = text;
  $(target).hidden = false;
}

function renderLooks() {
  if (!document.querySelectorAll) return;
  const look = nrLookFor(state, settings);
  document.querySelectorAll("#looks button").forEach(b => {
    const on = b.dataset.look === look;
    b.classList.toggle("active", on);
    if (b.setAttribute) b.setAttribute("aria-pressed", String(on));
  });
  if ($("looks-custom")) $("looks-custom").hidden = look !== "custom";
}

function renderControls() {
  document.querySelectorAll("#mode button").forEach(b =>
    b.classList.toggle("active", b.dataset.mode === settings.mode));
  for (const key of SLIDER_KEYS) {
    if (!$(key)) continue;
    $(key).value = nrSliderValue(settings, key);
    if ($(key + "-out")) $(key + "-out").textContent = nrSliderValue(settings, key) + "%";
  }
  renderLooks();
  const controlsDisabled = !hostname || !settings.enabled || !state.globalEnabled;
  $("controls").classList.toggle("disabled", controlsDisabled);
  document.querySelectorAll("#controls button, #controls input, #controls textarea").forEach(el => {
    el.disabled = !hostname;
  });
  document.querySelectorAll("#settings-custom-css button, #settings-custom-css textarea, #report-box button, #report-box select, #report-box textarea").forEach(el => {
    el.disabled = !hostname;
  });
}

function renderSiteList() {
  const list = $("site-list");
  list.innerHTML = "";
  const query = ($("site-search").value || "").toLowerCase();
  const all = Object.keys(state.sites).sort();
  $("sites-count").textContent = all.length ? String(all.length) : "";
  const hosts = all.filter(h => h.toLowerCase().includes(query));
  $("site-list-empty").hidden = hosts.length > 0;
  $("site-list-empty").textContent = all.length ? "No sites match your search." : "Sites you customize will appear here.";
  for (const host of hosts) {
    const li = document.createElement("li");
    const dot = document.createElement("span");
    dot.className = "dot" + (nrSettingsFor(state, host).enabled ? " on" : "");
    const name = document.createElement("button");
    name.className = "host"; name.textContent = host;
    name.title = "Toggle Dark Wrider for " + host;
    name.onclick = async () => {
      if (host === hostname) cancelPendingSave();
      state.sites[host] = { ...nrSettingsFor(state, host), enabled: !nrSettingsFor(state, host).enabled };
      if (host === hostname) { settings = { ...state.sites[host] }; refreshUI(); }
      await nrSaveSite(host, state.sites[host]).catch(() => showNote("Couldn't save — Chrome sync rejected it (custom CSS too large?)."));
      if (host === hostname) { await refreshRuntime(); refreshUI(); } else renderSiteList();
    };
    const remove = document.createElement("button");
    remove.textContent = "✕"; remove.title = "Forget settings for " + host;
    remove.onclick = async () => {
      if (host === hostname) { cancelPendingSave(); cssDirty = false; }
      delete state.sites[host];
      if (host === hostname) { settings = nrSettingsFor(state, hostname); refreshUI(); }
      await nrRemoveSite(host);
      if (host === hostname) { await refreshRuntime(); refreshUI(); } else renderSiteList();
    };
    li.append(dot, name, remove);
    list.appendChild(li);
  }
}

function saveSite(immediate, onSaved) {
  if (!hostname) return;
  state.sites[hostname] = { ...settings };
  const snapshot = { ...settings };
  const doSave = () => nrSaveSite(hostname, snapshot)
    .then(async () => {
      if (onSaved) onSaved();
      await refreshRuntime();
      refreshUI();
    })
    .catch(() => showNote("Couldn't save — Chrome sync rejected it (custom CSS too large?)."));
  if (immediate) { cancelPendingSave(); doSave(); return; }
  cancelPendingSave();
  saveTimer = setTimeout(doSave, 300);
}

function bind() {
  $("site-enabled").onchange = async e => {
    settings.enabled = e.target.checked;
    renderControls();
    // Keep allow/disallow lists from overriding this explicit toggle.
    const lists = nrListsAfterToggle(state, hostname, settings.enabled);
    if (JSON.stringify(lists.allowList) !== JSON.stringify(state.allowList) ||
        JSON.stringify(lists.disallowList) !== JSON.stringify(state.disallowList)) {
      state.allowList = lists.allowList;
      state.disallowList = lists.disallowList;
      await nrPatchMeta(lists).catch(() => {});
    }
    saveSite(true);
  };
  document.querySelectorAll("#mode button").forEach(b =>
    b.onclick = () => { settings.mode = b.dataset.mode; settings.engineChosen = true; renderControls(); saveSite(true); });
  for (const key of SLIDER_KEYS) {
    if (!$(key)) continue;
    $(key).oninput = e => {
      settings[key] = Number(e.target.value);
      $(key + "-out").textContent = settings[key] + "%";
      renderLooks();
      saveSite(false); // debounced; content script just swaps sheet text
    };
  }
  document.querySelectorAll("#looks button").forEach(b => {
    b.onclick = () => {
      if (!hostname) return;
      const look = NR_LOOKS[b.dataset.look];
      if (!look) return;
      for (const key of SLIDER_KEYS) settings[key] = look[key];
      // Balanced restores the default engine on new installations. Keep an
      // engine the user chose, or the engine preserved from an earlier version.
      if (b.dataset.look === "balanced" && state.filterDefault === true &&
          !settings.engineChosen && !(state.defaults && state.defaults.engineChosen)) {
        settings.mode = "filter";
      }
      // Stores an explicit per-site choice so this look also overrides the
      // global OLED option for this site only.
      settings.oled = look.oled;
      renderControls();
      saveSite(true);
    };
  });
  bindFineTune();
  $("custom-css").oninput = () => { cssDirty = true; };
  $("save-css").onclick = () => {
    if (!hostname) return;
    const nextCss = $("custom-css").value;
    settings.customCss = nextCss;
    saveSite(true, () => {
      if ($("custom-css").value === nextCss) cssDirty = false;
    });
  };
  $("reset-site").onclick = async () => {
    if (!hostname) return;
    cancelPendingSave();
    cssDirty = false;
    delete state.sites[hostname];
    settings = nrSettingsFor(state, hostname);
    await nrRemoveSite(hostname);
    $("site-enabled").checked = !!settings.enabled;
    $("custom-css").value = settings.customCss || "";
    await refreshRuntime();
    refreshUI();
  };
  $("apply-all").onclick = async () => {
    if (!hostname) return;
    state.defaults = { ...settings, enabled: true, customCss: "", engineChosen: true };
    await nrPatchMeta({ defaults: state.defaults });
  };
  $("global-enabled").onchange = async e => {
    state.globalEnabled = e.target.checked;
    renderControls();
    await nrPatchMeta({ globalEnabled: state.globalEnabled });
    await refreshRuntime();
    refreshUI();
  };
  $("auto-skip").onchange = async e => {
    state.autoSkipDark = e.target.checked;
    await nrPatchMeta({ autoSkipDark: state.autoSkipDark });
    await refreshRuntime();
    refreshUI();
  };
  if ($("follow-system")) $("follow-system").onchange = async e => {
    state.followSystem = e.target.checked;
    await nrPatchMeta({ followSystem: state.followSystem });
    await refreshRuntime();
    refreshUI();
  };
  if ($("oled")) $("oled").onchange = async e => {
    // A change to the global OLED option applies to every site, clearing
    // per-site OLED choices previously made with the quick looks.
    const on = e.target.checked;
    try {
      if (saveTimer && hostname) {
        cancelPendingSave();
        await nrSaveSite(hostname, { ...settings });
      }
      const current = await nrLoad();
      const items = {};
      for (const [host, site] of Object.entries(current.sites || {})) {
        if (site && typeof site.oled === "boolean") {
          const next = { ...site };
          delete next.oled;
          items[NR_SITE_PREFIX + host] = next;
        }
      }
      if (Object.keys(items).length) await chrome.storage.sync.set(items);
      const patch = { oled: on };
      if (current.defaults && "oled" in current.defaults) {
        // null follows the global option; nrPatchMeta merges defaults.
        patch.defaults = { ...current.defaults, oled: null };
      }
      await nrPatchMeta(patch);
    } catch {
      showNote("Couldn't save — Chrome sync rejected it (custom CSS too large?).");
    }
    state = await nrLoad();
    settings = nrSettingsFor(state, hostname);
    await refreshRuntime();
    refreshUI();
  };
  if ($("pdf-dark")) $("pdf-dark").onchange = async e => {
    state.pdfDark = e.target.checked;
    await nrPatchMeta({ pdfDark: state.pdfDark });
    await refreshRuntime();
    refreshUI();
  };
  if ($("save-lists")) $("save-lists").onclick = async () => {
    state.allowList = nrNormalizeHostList($("allow-list") ? $("allow-list").value : "");
    state.disallowList = nrNormalizeHostList($("disallow-list") ? $("disallow-list").value : "");
    settings = nrSettingsFor(state, hostname);
    await nrPatchMeta({ allowList: state.allowList, disallowList: state.disallowList });
    await refreshRuntime();
    refreshUI();
    showNote("Lists saved.");
  };
  if ($("report-send")) $("report-send").onclick = async () => {
    if (!hostname) { showNote("This page can't be reported."); return; }
    // Domain, problem category and the typed note only.
    const report = nrBuildReport({
      hostname,
      category: $("report-category") ? $("report-category").value : "other",
      note: $("report-note") ? $("report-note").value : ""
    });
    // Explicit Send only: open the prefilled issue for review. Nothing
    // has been transmitted before this click.
    if (chrome.tabs && chrome.tabs.create) chrome.tabs.create({ url: report.url });
    else window.open(report.url, "_blank");
  };
  const saveSchedule = async () => {
    state.schedule = {
      enabled: $("schedule-enabled").checked,
      start: $("schedule-start").value || "19:00",
      end: $("schedule-end").value || "07:00"
    };
    await nrPatchMeta({ schedule: state.schedule });
    await refreshRuntime();
    refreshUI();
  };
  $("schedule-enabled").onchange = saveSchedule;
  $("schedule-start").onchange = saveSchedule;
  $("schedule-end").onchange = saveSchedule;

  $("export").onclick = () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "dark-wrider-settings.json";
    a.click();
    URL.revokeObjectURL(a.href);
  };
  $("import").onclick = () => $("import-file").click();
  $("import-file").onchange = async e => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    let parsed;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      showNote("Couldn't import that file — it isn't valid settings JSON.");
      return;
    }
    const { state: clean, error } = nrNormalizeImported(parsed);
    if (!clean) { showNote(error); return; }
    try {
      cancelPendingSave();
      cssDirty = false;
      await nrReplaceAll(clean);
      state = clean;
      settings = nrSettingsFor(state, hostname);
      await refreshRuntime();
      refreshUI();
      showNote("Settings imported.");
    } catch {
      showNote("Couldn't save imported settings — Chrome sync rejected them (storage quota exceeded?).");
    }
  };

  window.addEventListener("pagehide", () => {
    if (!saveTimer) return;
    cancelPendingSave();
    if (hostname) nrSaveSite(hostname, { ...settings }).catch(() => {});
  });
}

init();


function bindTabs() {
  document.querySelectorAll("#tabs button").forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll("#tabs button").forEach(b => b.classList.toggle("active", b === btn));
      for (const page of ["site", "sites", "settings"])
        $("tab-" + page).hidden = page !== btn.dataset.tab;
      if (btn.dataset.tab === "sites") $("site-search").focus();
    };
  });
  $("site-search").oninput = renderSiteList;
}

// Wrider family style: paint the crimson fill of pill range sliders up to the current value.
(function () {
  function paint(el) {
    var min = parseFloat(el.min || '0'), max = parseFloat(el.max || '100'), v = parseFloat(el.value);
    var pct = max > min && isFinite(v) ? ((v - min) / (max - min)) * 100 : 0;
    el.style.setProperty('--wr-fill', Math.max(0, Math.min(100, pct)) + '%');
  }
  function paintAll() { document.querySelectorAll('input[type="range"]').forEach(paint); }
  document.addEventListener('input', function (e) { if (e.target && e.target.matches && e.target.matches('input[type="range"]')) paint(e.target); }, true);
  document.addEventListener('change', function (e) { if (e.target && e.target.matches && e.target.matches('input[type="range"]')) paint(e.target); }, true);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', paintAll); else paintAll();
  // Values set from storage land after load; repaint when attributes/DOM settle.
  window.addEventListener('load', function () { paintAll(); setTimeout(paintAll, 300); setTimeout(paintAll, 1200); });
  new MutationObserver(paintAll).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['value', 'min', 'max', 'hidden'] });
  // Popup scripts assign slider values as properties, which fire no event; keep the fill in sync.
  // Slider values assigned as properties fire no event, so repaint when a
  // range input's value is set instead of polling on a timer.
  const valueDesc = typeof HTMLInputElement === 'function' ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value') : null;
  if (valueDesc && valueDesc.set && valueDesc.get) {
    Object.defineProperty(HTMLInputElement.prototype, 'value', {
      configurable: true,
      enumerable: valueDesc.enumerable,
      get() { return valueDesc.get.call(this); },
      set(v) {
        valueDesc.set.call(this, v);
        if (this.type === 'range') paint(this);
      }
    });
  }
})();
