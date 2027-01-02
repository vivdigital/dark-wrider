# Changelog

All notable changes to Dark Wrider are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/).

## [3.0.3] - 2027-01-02

### Fixed

- Sites that are already dark are recognised more reliably and left alone. Some dark sites, such as the National Geographic home page, keep their page background transparent and put the dark color on a wrapper inside the page. The check looked at the first background color behind each sampled spot, which could be a light card color hidden under a photo, so it decided the page was light. In Filter mode that turned the dark page light.
- The check now looks at what is actually painted on top at each spot, and it does not count photos or video as light or dark.
- If a page becomes dark after it loads, for example when its content is drawn late, Dark Wrider checks again and stops theming it.

### Unchanged

- Light sites, including light sites with a dark header, are still darkened as before.

## [3.0.2] - 2027-01-01

### Fixed

- Filter mode no longer leaves some media as a photo negative. Embedded video players shown in a frame, such as the live player on some news sites, and other cross-origin frames are now shown in their normal colors.
- Embed and object media are re-inverted like images and video.
- Images inside a picture element are no longer inverted twice.
- Raster background images are re-inverted on any element, including figures and custom elements, not only a fixed list of tags.
- Media inside open shadow roots is re-inverted too.
- Player frames, background images and media added or changed after the page loads are picked up as the page changes.
- Media inside an element that is already re-inverted, such as a photo background, is no longer inverted a second time.

### Unchanged

- The Dynamic engine, the default settings, anti-flash behavior, and the hands-off behavior on disabled and already-dark sites are unchanged.

## [3.0.1] - 2026-12-31

### Fixed

- Dynamic mode now reads modern CSS colors such as oklch, oklab, lab, lch and color(), including the palette used by Tailwind 4. Headings and card text on those sites are converted instead of being left unreadable.
- Dynamic mode re-checks an element from the site's own styles after a class or state change, so a tab that becomes selected can show its selected colors instead of keeping the colors pinned by the first scan. While the element is hovered, pressed or focused, the re-check waits until that state ends, so hover styling is not mistaken for a new resting color.
- The Dynamic mode element budget counts only elements still on the page. After many themed rows leave a long-running page, later rows are themed again.
- Links that paint their own light or bright background, such as a yellow button, keep the site's text color instead of being forced to white.
- The anti-flash flag is stored only for sites that are themed, and the entry is removed when theming is turned off.
- Per-site settings store only the user's own changes. Existing full copies are trimmed on update without changing how those sites currently look, so later changes to the defaults can reach them.
- The popup repaints slider fills when a value changes instead of every 400 ms.
- The extension description no longer includes promotional wording, in every language.

### Unchanged

- Filter remains the default engine for new installations. Existing installations keep their engine.
- Disabled sites and pages that are already dark are still left untouched, and anti-flash behavior is unchanged.

## [3.0.0] - 2026-12-30

### Added

- Auto: follow system. When on, pages are themed only while the operating system or browser color scheme is dark, and pages switch live when the system setting changes. Off by default.
- Quick looks: Soft, Balanced, Deep and True black set the sliders in one tap and are saved per site. Manual changes that don't match a look show Custom. True black enables OLED true black for that site only.
- Warmth, Saturation, and Dim sliders, grouped under the collapsible "Fine-tune" section. Defaults are neutral; values are saved per site and in the defaults used everywhere.
- OLED true black option, which uses a pure black base on darkened pages.
- Dark scrollbars on pages darkened in Filter mode, matching the dark scrollbars Dynamic mode already drew. Skipped and disabled pages are untouched.
- Always allow and Never theme domain lists in Settings. A domain covers its subdomains, and the most specific entry wins. The Alt+Shift+D site shortcut now overrides a list entry the same way the popup toggle does.
- Native-dark registry: a small built-in list of always-dark sites, checked before the already-dark sampler.
- Report this site in the popup footer: pick a problem and add an optional note, then Send opens a prefilled GitHub issue. The report contains only the domain, the problem category and the note.
- Embedded PDFs are darkened in Dynamic mode (toggle in Settings). Chrome's built-in PDF viewer cannot be themed by extensions, so a bare PDF tab is unchanged; the popup says so on PDF tabs. The PDF stylesheet is added only on pages that contain a PDF and is removed when Dark Wrider turns off.
- Popup and listing strings in Spanish, Portuguese (Brazil), German, French, and Japanese, in addition to English.

### Changed

- Filter is now the default engine for new installations and their new sites. Existing installations retain their stored engine (Dynamic if none was stored), and explicit site choices are preserved. Balanced uses Filter on new installations unless the user chose an engine.

- Simplified the popup: the This site tab shows Quick looks and Brightness by default. Engine, the remaining sliders, Reset this site and Use as default everywhere moved into Fine-tune, which is closed by default and remembers its last state.
- Moved per-site Custom CSS to the Settings tab and made Report this site a small footer link.
- The Wrider Scanner in the popup header now sweeps one way only, left to right, and restarts every 1.6 seconds, like the rest of the Wrider family.
- Subdomain preferences: settings saved for a domain are inherited by its subdomains, and a subdomain's own settings override them.
- Includes the 2.4.18 fixes for disabled, scheduled-off and already-dark pages.

### Fixed

- Dynamic mode: hovering, focusing or pressing elements no longer makes their shades or those of their ancestors jump. Interactive stylesheet rules, including cross-origin stylesheets, are rewritten with a cached color mapping; rescans keep already mapped colors, and color transitions are disabled to prevent flashes.

- Per-site settings are read again on single-label hosts such as localhost.

## [2.4.18] - 2026-12-30

### Fixed

- Disabled sites and pages skipped because they are already dark are left untouched. Disabled sites no longer watch the document while it loads, and a stale anti-flash flag can no longer inject a temporary stylesheet before current settings are read.
- Turning Dark Wrider off now restores original inline styles and photo background classes exactly, including elements changed only on hover, and preserves later style edits made by the site. Pending hover refreshes, scans, and startup listeners are cancelled.

- If a page renders or switches to its native dark theme after Dark Wrider started automatically, Dark Wrider now restores the page and leaves it untouched. An explicit per-site on setting still overrides this.

## [2.4.17] - 2026-12-29

### Changed

- Brighter, larger toolbar icons in Wrider crimson.

## [2.4.16] - 2026-12-29

### Changed

- The Wrider Scanner in the popup header now sweeps smoothly back and forth, left to right and back again, with one full cycle every 1.8 seconds and a trailing glow behind the lit LED. Before, it ran left to right only and jumped back to the start. When the system asks for reduced motion, the sweep still stops and the center LED stays lit.

## [2.4.15] - 2026-12-29

### Fixed

- The popup status line could say "Dark mode is off" after turning a site off and back on, even though the site toggle was on and the page was dark. The popup asked the page for its state right after saving, before the page had applied the change, and never asked again. It now re-reads the page state when the page reports that it applied a change, and also refreshes when settings change elsewhere (keyboard shortcuts or another window).
- On pages with embedded frames, the popup could read a frame's state instead of the page's. In Filter mode embedded frames are intentionally left unthemed, so a freshly opened popup could say "Dark mode is off" while the page was dark. The popup now asks only the top frame.
- Toggling or removing the current site from the Sites list now refreshes the status line right away.

## [2.4.14] - 2026-12-27

### Added

- Added a gentle, optional review invitation at the bottom of the popup: "Enjoying Dark Wrider? Help others find it" with a muted crimson Rate button (opens the Chrome Web Store reviews page in a new tab) and a dismiss button. It appears only after at least 3 days and 5 uses, never on first launch, never blocks any feature, and never appears again once dismissed or once Rate is clicked. No new permissions; the counts stay in local storage. The Rate link uses this install's Chrome Web Store ID, falling back to Dark Wrider's published listing.

## [2.4.13] - 2026-12-27

### Changed

- Removed every remaining trace of the extension's former name from the source, tests, changelog, and docs. Settings saved by earlier versions still migrate automatically: the legacy storage-key prefix is now assembled at runtime instead of being written out, so existing users keep their settings.

## [2.4.12] - 2026-12-27

### Changed

- High-contrast v2 16px and 32px toolbar icons: solid white silhouettes with vivid Wrider Red scanner bars and a thin dark outline, so the icon stands out on black, dark, and light Chrome toolbars. The 48px and 128px dark-tile badges are unchanged. The dimmed OFF icons at 16px and 32px got the same high-contrast treatment.
- Chrome Web Store listing name is now "Dark Wrider — Dark Mode & Night Theme for Every Website" and the short description is now "Smart dark mode for every website with per-site engines, theme presets, auto scheduling & image protection. 100% free & local."

## [2.4.11] - 2026-12-26

### Changed

- New full-bleed 16px and 32px toolbar icons, so the moon and Wrider Scanner bar read clearly on dark and light Chrome toolbars. The 48px and 128px dark-tile badges are unchanged.
- The toolbar "ON" text badge is gone. The toolbar icon now shows the bright icon when the current site is themed and a dimmed icon when it is off (site disabled, outside the schedule, skipped as already dark, or a restricted browser page), with the badge text always empty so nothing covers the icon. The existing live-state query and cache still decide which icon is shown, and any stale badge text is cleared on install or update.

## [2.4.10] - 2026-12-26

### Fixed

- Retail product photos (Lowe's, Target, Home Depot, Walmart, and similar) no longer turn near-black in Dynamic mode. Those sites put `mix-blend-mode: multiply` (or `darken` / `color-burn`) on product images so white photo backgrounds disappear into light-gray cards; once Dark Wrider darkened the card, the blend crushed the photo. The Dynamic stylesheet now paints `img`, `picture`, `canvas`, `video`, and `svg` with `mix-blend-mode: normal`.
- The Dynamic scan also neutralises `mix-blend-mode: multiply` / `darken` / `color-burn` set inline with `!important` on a media element, and the same blend modes on a wrapper (`div`, `a`, `figure`) around a photo. Photo background images using `background-blend-mode: multiply` / `darken` / `color-burn` are neutralised too.
- Blend overrides are recorded like other inline fixes, so turning Dark Wrider off (or switching modes) restores the site's original blend modes and inline styles exactly.

### Added

- Unit and Playwright Chromium tests in `tests/blend.test.js` (fixture `tools/blend_fixture.py`) covering blend modes on images, wrappers, inline `!important`, and background images, rendered pixel brightness inside darkened cards, and clean restoration when turned off.

## [2.4.9] - 2026-12-26

### Fixed

- Restricted browser internal pages (`chrome://`, `edge://`, `chrome-extension://`, `about:blank`, `file://`, and Chrome Web Store URLs) are no longer treated as themeable hostnames in `background.js` and `popup.js` via shared `nrHostFromUrl()`.
- `background.js` now queries/caches content-script state (`dw-get-state` / `dw-state`) so `tabs.onUpdated` `status: "complete"` does not overwrite a skipped-already-dark badge back to **ON**, ignores unrelated `storage.onChanged` host updates, and wraps command handlers against storage errors.
- `content.js` tracks `appliedOnce` so a late `chrome.storage.local` anti-flash read cannot inject a black background after `apply()` already disabled theming, skips pre-style injection in Filter-mode iframes, and only writes the flash flag from the top frame.
- `popup.js` cancels pending debounced slider saves on reset, site removal/toggle, and import so a stale timer cannot overwrite those actions.
- `popup.js` preserves unsaved Custom CSS drafts across slider saves and rejected CSS saves (`cssDirty` only clears after save succeeds).
- `popup.js` disables `#controls` and its inner inputs/buttons on non-themeable pages, preventing accidental global default mutation or empty-host removal.
- Import validation (`nrNormalizeImported` in `shared.js`) now rejects invalid schedule times (such as `25:99`) and malformed hostnames, checks Chrome `storage.sync`'s 8 KB per-item quota before writing, and separates JSON syntax errors from sync quota errors.
- Import validation (`nrNormalizeImported`) now truly rejects the whole import with a clear error when a schedule start/end time is invalid (such as `25:99`) or a site name is not a valid hostname, instead of silently falling back to the default times or dropping the malformed site. Missing schedule times still use the defaults.
- Resetting or removing a site (`nrRemoveSite`) now deletes both `darkWrider:site:<host>` and the legacy pre-rename site key, so a migration that failed earlier can never bring back old settings for that site.
- `background.js` now asks the live content script (`dw-get-state`) first when `storage.onChanged` updates the current site or meta, falling back to storage only when the tab can't be reached, so an already-dark page that was skipped no longer briefly flashes **ON**.

### Changed

- Renamed remaining active pre-rename identifiers to Dark Wrider: storage keys (`darkWrider:meta`, `darkWrider:site:<host>`), runtime messages (`dw-state`, `dw-get-state`), DOM markers (`data-dw-fixed`, `data-dw-chrome`, `.dw-photo-bg`), and the CI env var (`DW_REQUIRE_BROWSER`).
- Added automatic one-time migration (`nrMigrateLegacyStorage()`) and a read fallback in `nrLoadForHost()` so existing user settings saved under the pre-rename keys carry over safely without overwriting newer `darkWrider:*` entries.
- Added unit tests in `tests/bugs.test.js` and `tests/shared.test.js` covering `background.js`, `content.js` anti-flash races, `popup.js` races/guards, `nrHostFromUrl()`, `nrNormalizeImported()`, and legacy storage migration.

## [2.4.8] - 2026-12-26

### Changed

- Renamed the extension to Dark Wrider, with the new Dark Wrider icon set.
- Applied the finalized Wrider Family Style Guide: italic bold Wrider wordmark, cool crimson 9-LED Wrider Scanner, Neutral Obsidian surfaces, Machined Soft-Square controls, and muted crimson buttons.
- Existing settings carry over unchanged.

## [2.4.7] - 2026-12-24

### Changed

- Replaced the extension icons with the Wrider Scanner icon set: `icons/icon16.png`, `icons/icon32.png`, `icons/icon48.png`, `icons/icon128.png`.
- Added the master vector source `icons/icon.svg` (not included in the release zip).

## [2.4.6] - 2026-12-23

### Changed
- Popup restyled from navy (`#1c1c2e`, `#2a2a44`) to neutral Obsidian: `#121212` base, `#1a1a1a`/`#1f1f1f`/`#242424` surfaces, `#2e2e2e`/`#363636` borders, `#f5f5f5` text, `#9a9a9a` muted labels. Wrider Red accent unchanged.

### Fixed
- CI installs Playwright, Chromium and Pillow so the browser contrast tests run instead of being skipped. The fixture falls back to Playwright's bundled Chromium when no system Chrome is found, and `NW_REQUIRE_BROWSER=1` (set in CI) turns a missing browser into a failure.

## [2.4.5] - 2026-12-23

### Fixed

- Hovering a table or list row could flash the row white with unreadable light text (seen on SMTP2GO). Dynamic mode only saw resting styles, so light `:hover` backgrounds from stylesheets were never darkened. Dynamic mode now rewrites readable `:hover` rules that paint a light background to graphite `#242424`, keeps hovered table rows on `#242424`, and checks the hovered element chain on `mouseover` so cross-origin stylesheets can't flash a white row either. Only the row and its direct cells are touched, so badges inside cells keep their colours.

### Changed

- New neutral Obsidian theme: canvas `#121212`, elevated surfaces about `#1f1f1f`–`#282828`, hairlines `#2e2e30`, text `#f5f5f5`, scrollbar track `#181819` and thumb `#3e3e40`. This replaces the `#181a1b` base.
- Dynamic mode neutralises pale blue/blue-grey UI chrome (such as Google's `#f0f4f9`, `#edf2fa` and `#e8f0fe`) to neutral graphite, removing the blue/black mix. Pale red alerts, yellow warnings and coloured badges keep their hue. White lands on `#121212`, and slightly darker light greys step up to elevated graphite so cards and toolbars separate from the canvas.
- Filter mode repaints pale blue chrome neutral light grey before inversion, so it comes out neutral graphite instead of dark navy. The page-wide filter stays plain CSS, so the Google Sheets menu bar and toolbar stay intact.
- Hyperlinks are bright white `#ffffff` instead of lightened blue or lavender, in both modes. Underlines are left to the site, and button-like links keep their coloured fills.
- Google Sheets grid: white cells render as about rgb(22, 22, 22), neutral, with black cell text about rgb(233).

## [2.4.4] - 2026-12-23

### Fixed

- Google Sheets lost its menu bar and formatting toolbar in Filter mode (the default for docs.google.com), and the sheet tab bar was drawn under the title as well as at the bottom. v2.4.3 added an SVG reference filter to the Filter-mode filter on `<html>` and injected the SVG into the page. That combination made Chromium mis-paint the Sheets chrome. The SVG filter and the injection are removed, and `<html>` uses a plain CSS filter again.

### Changed

- The default dark base is `#181a1b` (Dark Reader's charcoal) instead of `#1e1e1e`, which looked washed out. Text is `#e8e6e3`, borders and `<hr>` are `#35383a`, and scrollbars use a `#1e2022` track with a `#484c4f` thumb.
- Dynamic mode restores the 0.45 saturation cap and the original lightness curve, starting at `#181a1b`, so tinted backgrounds keep their colour.
- Google Sheets grid: white cells render as about rgb(25, 25, 25) and black cell text as about rgb(230, 230, 230) in both modes, instead of v2.4.3's rgb(30, 30, 30) cells with rgb(225) text. Dynamic mode uses `invert(0.902) hue-rotate(180deg)` on the grid canvas. Filter mode uses `invert(0.098)` on the grid canvas only.

## [2.4.3] - 2026-12-23

### Changed

- The default dark base is now soft charcoal `#1e1e1e` instead of near-black (`#0f0f0f`–`#121212`), for a softer appearance on sites such as Google Sheets and Drive.
- Dynamic mode: the page and body background, the early anti-flash background, and the fallback surface are `#1e1e1e`. White backgrounds darken to `#1e1e1e` and light grey surfaces to about `#202020`. Tinted light backgrounds keep a muted tint and are lifted slightly, so pale red alerts become a deep muted red (about `#351d1d`) instead of near-black. Light borders and `<hr>` use `#3e3e42`, and scrollbars use a `#252526` track with a `#4a4a4a` thumb.
- Dynamic mode: dark buttons still get their subtle light outline on the lighter charcoal base (the blend threshold was raised to match).
- Filter mode: the page is still inverted on `<html>`, then an injected SVG filter raises the black floor to `#1e1e1e` (per-channel lighten). Light text and photo highlights are unchanged, and only near-black pixels in photos are lifted to charcoal. `position: fixed` headers keep working, and the SVG filter is removed when theming is turned off.
- Google Sheets: white grid cells render as `#1e1e1e` in both modes. In Dynamic mode the grid canvas uses `invert(0.882) hue-rotate(180deg)`.

## [2.4.2] - 2026-12-23

### Fixed

- Light alert banners that appear or change colour after the first scan (class/style/`disabled` changes on existing elements) kept their light background while their text was lightened, making the message unreadable. Attribute changes are now watched and the affected elements re-checked, while Dark Wrider's own inline-style writes are ignored so there is no feedback loop. Inputs that turn light when disabled are re-darkened the same way.
- Dark/black buttons on dark cards had no visible edge. They now get a subtle light inset outline when neither their fill nor their border separates them from the surface behind (no layout shift).
- Neutral navigation links (black text) were forced to link blue by the base stylesheet. Links are no longer blanket-recoloured; dark link text is lightened with its hue kept, so black nav links become light grey and blue links stay blue.
- Google Sheets: the cell grid is painted on `<canvas>`. Filter mode re-inverted every canvas (leaving the grid white) and Dynamic mode never touched canvas. On `docs.google.com/spreadsheets` the grid canvas is now inverted in Dynamic mode and no longer re-inverted in Filter mode, so the cells go dark with the toolbar.

### Changed

- The Grayscale slider now sits above the Sepia slider in the popup. Grayscale still defaults to 0%.

## [2.4.1] - 2026-12-23

### Added

- Committed `icons/icon16.png`, `icons/icon32.png`, `icons/icon48.png`, and `icons/icon128.png` so the extension can be loaded unpacked straight from GitHub.
- GitHub Actions workflow that runs unit tests, validates the manifest and icons, and builds a zip artifact.
- Automated unit tests for shared settings, schedule, storage writes, slider filters, and packaging checks.
- Popup status line that reports whether theming is actually active, separate from the per-site toggle.

### Changed

- Version bumped from 2.4.0 to 2.4.1.
- `nrSave()` now writes only keys whose values changed. Popup, keyboard shortcuts, and import use targeted meta/site writes so concurrent updates are less likely to clobber each other.
- Slider drags stay debounced, and a pending slider save is flushed when the popup closes.
- Dynamic mode applies a `:root` filter only when brightness, contrast, sepia, or grayscale leave their neutral defaults.
- Already-dark detection waits until `document.body` exists, while flash-prevention can still paint early.
- Turning theming off or switching engines cancels in-flight Dynamic scans and Filter photo tagging.
- Schedule checks now run in every frame, not only the top frame.
- Flash-prevention uses `chrome.storage.local` instead of a page-visible `sessionStorage` `nw-on` marker.

### Removed

- Unused `tabs` and `activeTab` permissions. `<all_urls>` host permissions already allow reading the current tab URL, and dropping `tabs` avoids the extra browsing-history warning.

### Fixed

- Duplicate `#site-list` `max-height` rules in `popup.css`.
- "Leave already-dark sites alone" missing on normal loads because the content script ran at `document_start` before `<body>` existed.
- Fixed headers breaking on many sites because Dynamic mode always set a CSS filter on `:root`.

## [2.4.0] - 2026-12-22

### Added

- Per-site on/off, Dynamic and Filter engines, and brightness/contrast/sepia/grayscale sliders.
- Optional active-hours schedule, custom CSS per site, and settings export/import.
- Toolbar badge, keyboard shortcuts, and anti-flash painting on reload.
- Settings sharded per site in `chrome.storage.sync`.

### Fixed

- Site presets now beat "default everywhere" settings.
- Already-dark detection no longer samples a page Dark Wrider already darkened.
- Toggling off restores original inline styles.

## [2.0.0] - 2026-12-22

### Added

- Initial public Dark Wrider release: dark mode for arbitrary sites, with a performance-minded Dynamic engine for heavy apps such as Gmail.
