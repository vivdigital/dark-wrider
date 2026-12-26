# Dark Wrider — Spec

Lightweight living spec for Dark Wrider, part of the Wrider family.

## Collaboration workflow

| Role | Responsibility |
|---|---|
| **Meta Muse** | Writes specs and UX: goals, exact behavior, acceptance criteria, and out of scope. |
| **Forge** | Sole code owner. Implements approved specs and opens or updates pull requests. |
| **Gemini** | Reviews pull requests for correctness, spec alignment, and style-guide compliance. |
| **Fred** | Final approval. Merges pull requests and publishes releases and Chrome Web Store updates. |

How work moves:

1. Meta Muse (or Fred) writes a spec using the 4-part Handoff Block in [the Spec Handoff issue template](../.github/ISSUE_TEMPLATE/spec-handoff.md): **Goal**, **Exact changes / UX behavior**, **Acceptance criteria**, **Out of scope**.
2. Fred applies the `ready-for-forge` label when the spec is ready to implement. The label is never applied automatically.
3. Forge implements the change and opens or updates a pull request using [the pull request template](../.github/PULL_REQUEST_TEMPLATE.md).
4. Gemini reviews the pull request. Review feedback is addressed on the same pull request.
5. Fred gives final approval, merges, and decides on releases and Chrome Web Store publishing. Forge never auto-merges or publishes to the Chrome Web Store without Fred's OK.

## Wrider Family Style Guide

Every change must follow the Wrider Family Style Guide:

- **Surfaces:** Neutral Obsidian `#121212`, `#1a1a1a`, `#1f1f1f`, `#242424`.
- **Wordmark:** upright bold `#f5f5f5` product name, a single space, then italic bold `#ff3131` *Wrider*.
- **Wrider Scanner:** shared 9-LED `.wrider-scanner` badge. Housing `#0a0a0c`, border `#2b1013`; LEDs lit `#e62932` (glow `rgba(230, 41, 50, .75)`), trail `#87161c`, idle `#2e0a0d`.
- **Machined Soft-Square controls:** `8px` radius on buttons, inputs, closed selects, and open dark dropdown menus (`6px` on inner menu items and segmented tabs); pill `999px` toggles with muted crimson `#9e1b22` active track; pill range sliders with a dark `#2a2a2a` track and crimson fill; `4px` rounded-square checkboxes with crimson checked fill; `1px #2e2e2e` borders; `14px` top padding.
- **Muted crimson CTAs:** resting `#9e1b22`, hover `#c2353b`, active `#b8252d`, border `#87161c`, label `#f5f5f5`.
- **Zero `text-shadow`** on button text or fonts.
- **Zero third-party car-brand references** anywhere in code, comments, or copy. Use **Wrider Red** and **Wrider Scanner**.

## Current Spec

**v2.4.11** — full-bleed toolbar icons and icon-state indicator:

- icons/icon16.png and icons/icon32.png are Lumen's full-bleed toolbar icons; icons/icon16-off.png and icons/icon32-off.png are the dimmed OFF pair. icons/icon48.png and icons/icon128.png are unchanged.
- background.js no longer sets the "ON" badge text. It keeps the badge text empty and calls chrome.action.setIcon() with the bright icon when the current tab is themed and the dimmed icon when it is off, using the same live-state query, cache, and storage fallback as before. Stale badge text is cleared on install/update.
- Previous: **v2.4.10** — retail product image blend fix (branch `fix/retail-image-blend-mode`):

- Dynamic mode keeps product photos bright on retail sites that use `mix-blend-mode: multiply` / `darken` / `color-burn`: the Dynamic stylesheet resets media (`img`, `picture`, `canvas`, `video`, `svg`) to `mix-blend-mode: normal`, and the Dynamic scan neutralises inline `!important` media blend modes, wrapper-level blend modes around photos, and `background-blend-mode` on photo backgrounds. Overrides restore on disable.
- Previous: **v2.4.9** — bug fixes & legacy rename (branch `fix/bug-fixes-2-4-8`, PR #11):

- Shared `nrHostFromUrl()`, `nrUtf8Bytes()`, `nrNormalizeImported()`, and `nrMigrateLegacyStorage()` in `shared.js`.
- Restricted URL handling and truthful badge caching/querying in `background.js`.
- Anti-flash race fix (`appliedOnce`) and Filter-mode iframe flash guard in `content.js`.
- Reset/import/toggle debounce cancellation, dirty Custom CSS preservation, disabled `#controls` on restricted pages, and separate JSON vs sync-quota import errors in `popup.js`.
- v2.4.9 tightening: import rejects invalid schedule times and malformed hostnames with clear errors; site reset/removal deletes the legacy `nightWrider:site:<host>` key too; badge updates on `storage.onChanged` query the live content script before falling back to storage.
- Renamed remaining active Night Wrider identifiers to Dark Wrider (`darkWrider:*` storage keys with automatic one-time migration from `nightWrider:*`, `dw-*` messages/DOM markers, and `DW_REQUIRE_BROWSER`).

## UX Notes

For **Muse** (UX & spec follow-ups from the v2.4.8 evaluation):

- **Action feedback:** **Use as default everywhere** and **Apply CSS** currently show no confirmation state; `showNote()` also overwrites the active site hint in `#site-note`. Consider a lightweight transient toast/status line.
- **Already-dark override discoverability:** When `#site-status` reads `"Left alone (already dark)"`, consider a one-click **Darken anyway** action instead of requiring users to toggle off and back on.
- **Keyboard focus & ARIA:** `.switch input` hides native focus outlines (`opacity: 0; width: 0; height: 0`); add `.switch input:focus-visible + .track` (plus `:focus-visible` outlines on custom checkboxes/sliders/buttons), `role="tablist"`/`role="tab"`/`aria-selected`/`role="tabpanel"` on tabs, and `aria-label` on `#site-enabled` and site-list delete buttons.
- **Sites tab & Custom CSS polish:** Show a subtle `Dynamic`/`Filter` badge and CSS indicator per host in **Sites**, and add a live byte counter against Chrome sync's 8,192-byte per-item cap under the Custom CSS textarea.
- **Hyperlink styling trade-off:** `a:any-link, a:any-link *` forces all descendants inside links to pure `#ffffff` (or `#000000` before invert). Consider narrowing for nested muted captions, status badges, or bright saturated button-links.

## Open Items

Prioritized follow-up PRs for **Muse** (spec) and **Forge** (dev/merge/publish):

### Performance PR
- [ ] Scope `content.js` attribute `MutationObserver` (currently clears `scanned` and re-queues the entire subtree on `class`/`style` changes, contradicting the top header comment).
- [ ] Track scanned nodes with a `WeakSet`, chunk via `scheduleIdle`, and avoid full-DOM `querySelectorAll("*")` rescans in Filter-mode `startChromeNeutralize()`.
- [ ] Prune detached nodes from `hoverFixed` (`Map`), handle `TH` alongside `TD` in `onHoverOut`, and skip re-enqueueing inside `stopHoverWatch()`.
- [ ] Reset `counted` (`WeakSet`) in `clearDynamic()` so `MAX_FIX` continues to cap re-fixes after toggling off/on.
- [ ] Preserve `@media`/`@supports`/`@layer` conditions and use paren/quote-aware selector splitting in `collectHoverRules()`.
- [ ] Traverse open `shadowRoot` before the `MAX_FIX` early return and support observing dynamic changes inside open shadow roots.
- [ ] Support modern CSS Color 4 syntax (`rgb(255 255 255 / 0.9)`, `oklch(...)`) in `parseRGB()` / `hoverOverrides`.

### UX & Tooling PR
- [ ] Sync `tools/make_icons.py` with `icons/icon.svg` (currently `make_icons.py` still generates the old nose-only 9-LED icon, and CI runs `make_icons.py && git checkout -- icons`). Align SVG LED count/palette with `SPEC.md` if desired.
- [ ] Remove the 400ms `setInterval(paintAll, 400)` polling loop in `popup.js` by calling `paintAll()` directly from `renderControls()`.
- [ ] Replace `setInterval` schedule checks with `chrome.alarms` at the exact next start/end boundary in `background.js` so transitions happen on the minute.
- [ ] Include `schemaVersion` and `exportedAt` in exported settings JSON and delay `URL.revokeObjectURL()` briefly.
- [ ] Refactor brittle source-substring assertions in `tests/extension.test.js`, `tests/style.test.js`, and `tests/final-style.test.js` into behavior checks where practical, and add browser tests for `pageIsAlreadyDark()`, iframe inheritance, and Shadow DOM.
- [ ] Make `nrSame()` in `shared.js` key-order independent to avoid redundant sync writes.
- [ ] Optional follow-up refactor: rename remaining internal `nr*` / `NR_*` JS identifiers in `shared.js` (and remove `NR_LEGACY_*` migration helpers in a future major version once users have upgraded past v2.4.x).
- [ ] Fix minor `CHANGELOG.md` typo in `[2.4.5]` (``Grok `ot`` -> `Grok Bot`).
