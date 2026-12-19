# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.12.0] - 2026-12-20
### Added
- GUI tab heartbeat (`POST /api/heartbeat`) and `pagehide` beacon (`POST /api/bye`) with graceful auto-shutdown (`autoShutdown: true`) after the last browser tab closes (with refresh grace period and `isBusy` guard).
- Support for handling partial states, multi-range verification, rollback, and post-write verification in `src/core/region-patcher.js` (with corresponding status messaging in CLI and GUI).
- Step-by-step **Fonts & Appearance** and **Region Fix** GUI guides with screenshots of both tabs (`docs/gui-preview.png` and `docs/gui-region-preview.png`) in `README.md` and `README.en.md`.

### Changed
- Reorganized the repository into `src/core/`, `src/cli/`, and `src/gui/` (separating `public/index.html`, `public/css/{base,fonts,region}.css`, and `public/js/*.js`).
- Extracted shared atomic file helpers (`src/core/fs-utils.js`) and reused `resolveResourcesDir()` from `src/core/region-patcher.js` across `src/gui/http-helpers.js`.
- Switched `npm test` to `scripts/run-tests.js` so syntax checks pass cleanly and `npm run build:portable` does not abort when gitignored `test/run-tests.js` is absent on fresh clones.
- Updated `scripts/build-portable.ps1` to write POSIX forward-slash (`/`) ZIP entries instead of PowerShell `Compress-Archive` backslashes.
- Updated `Antigravity-Patcher.vbs` and `scripts/AntigravityLauncher.cs` (recompiled `Antigravity Patcher.exe`) to launch `src/gui/server.js` and stop both current and legacy `font-gui.js` processes.
- Added `test/`, `tests/`, `coverage/`, temp/lock/backup, and editor files to `.gitignore` and untracked `test/run-tests.js` from Git while keeping it locally.

### Fixed
- Fixed template-literal double-escaping in `escapeCssFontName()` that previously caused a client `<script>` syntax error and disabled all GUI buttons.
- Fixed vertical and horizontal card/tab jumping when switching GUI tabs (`body { align-items: flex-start; }` and `html { scrollbar-gutter: stable; }`).
- Added `isBusy` concurrency guard to `POST /api/save`, cross-process `acquireFileLock()` to CLI `--save-only`, and atomic temp-write + rename to `saveConfig()`.
- Fixed `sanitizeRuntimeRtl()` to return `fallback` instead of `Boolean(val)` for invalid non-boolean/non-string values.
- Made `findNpmCliPath()` scan `PATH` (sharing `findCliScriptPath()` with `findNpxCliPath()`) and avoided Windows `shell: true` with an args array (`DEP0190`) in `installAsarPackage()`.
- Removed duplicate `@font-face` stylesheets after dynamic refresh (`#initialFontsCss`), injected `APP_VERSION` directly into cached `index.html`, and switched `readJsonBody()` to `Buffer.concat()` for safe multi-byte UTF-8 handling.
- Removed unused `normalizeWindowsPath()` and capped `VERSION_CACHE` at 64 entries in `src/core/region-patcher.js`.
- Removed duplicate hero screenshot and aligned `npm install` wording across `README.md` and `README.en.md`.
- Cleaned up redundant `justify-content` declaration on `.region-actions` in `src/gui/public/css/region.css`.
- Refreshed `docs/gui-preview.png` for `v1.11.0`+ and added `docs/gui-region-preview.png`.

## [1.11.0] - 2026-12-19
### Added
- Cross-process `.agylock` locking (`acquireFileLock`) with stale/dead-PID recovery serialized through a short-lived reap guard so concurrent cleanup has a single winner.
- Dependency-free ASAR header reading, structured PowerShell UTF-8 registry discovery (preserving non-ASCII install paths), and regression tests for all hardening fixes.
- Per-family SIL OFL 1.1 license files (`fonts/<Family>/OFL.txt`) plus Apache-2.0 notices for the Latin glyph portions of Sahel, Samim, and Shabnam; the portable build now validates them before packaging.
- `patcherVersion` in patch status (keeping `patchedAppVersion` as a compatibility alias), `fontFaces` in GUI status payloads, and font synchronization for CLI `--save-only` when `app.asar` is already patched.

### Fixed
- `applyPatch()` extracts, injects, and packs before modifying backup, fonts, or config, stages font updates before swapping `resources/antigravity-fonts`, and guards backup rollback with `asarReplaced` so a post-swap metadata/config failure never deletes or reverts a valid backup.
- `applyPatch()` no longer overwrites a valid unpatched backup when re-applying over an already-patched `app.asar`; patched-state detection now covers every main-entry candidate, matching `findMainJs()`. Stale backups are refreshed after an Antigravity update even when patch metadata is missing.
- `replaceFileSafely()` no longer deletes `targetFile` before `renameSync`, rolls back from `.prev-*` on fallback errors, rejects directory targets, and ignores temp cleanup errors after a successful copy; `writeFileAtomically()` adds random temp suffixes for config and metadata writes.
- `runAsarCommand()` eliminates raw `shell: true` command interpolation (searches `PATH` for `npx-cli.js`, uses `shell: false` on POSIX, and gives a clear install error on Windows when `npx-cli.js` is absent).
- `isValidUnpatchedAsarBackup()` reuses `readAsarHeader()`, scans all main-entry candidates, and rejects empty archives without a main entry; `restorePatch()` verifies `meta.backupAsarHash` before restoring and refuses to restore when the current `app.asar` is unpatched.
- `readAsarEntry()` validates offsets and entry sizes against the actual archive file size before allocating buffers.
- `findAsarPath()` rejects non-`.asar` custom paths, strips surrounding quotes, expands `%ENV%` variables for both custom paths and `ANTIGRAVITY_ASAR`, picks the highest Antigravity version across multiple Windows installs (matching `findManagerBinary()`), and passes the target platform into candidate deduplication.
- `resolveManagerPath()` supports `<install>/resources/language_server.exe` and case-insensitive environment expansion; `readAntigravityVersion()` supports root-level `language_server.exe` with nested `resources/app.asar`.
- `findRegistryInstallRoots()` falls back to `reg.exe` when PowerShell prints non-JSON output without `HKEY_` records; `compareVersionStrings()` respects SemVer prerelease ordering.
- `checkManagerRunning()` and `checkAntigravityRunning()` force UTF-8 PowerShell output and filter by `ExecutablePath` (with `EBUSY`/`ETXTBSY`-only write-probe fallback) so unrelated installations and read-only files are not falsely reported as running; failed lock metadata writes remove the lock file.
- `buildFontFaceRules()`, `buildCssFromSpec()`, and client-side GUI `style.fontFamily` assignments safely escape CSS font names; initial SSR `<style id="guiFontFaces">` escapes `</style`; icon exclusions target explicit icon class patterns (including `-icon ` and `material-icon`) instead of arbitrary substrings like `favicon`.
- `fetchHttpsJson()` follows up to 3 HTTPS redirects, blocks HTTPS-to-HTTP downgrades, and detects redirect loops.
- GUI refreshes `@font-face` CSS dynamically via a single `buildFontCatalog()` pass, preserves unsaved Font edits when Region path changes do not sync `app.asar`, skips font sync while Antigravity is running in `POST /api/save` (and CLI `--save-only`), fixes `previewUser` alignment in `auto` mode, and reports the patcher tool version accurately.
- Injected Electron DOM helper scopes shadow-root updates to added nodes, caches discovered shadow roots without keeping detached roots (pruned automatically), and hooks `attachShadow` so shadow roots created after setup are styled too.

### Changed
- **Breaking:** Upgraded `@electron/asar` to `^4.3.4` (0 audit vulnerabilities) and raised the minimum Node.js requirement from `18` to `>=22.12.0` across `package.json`, lockfile, READMEs, launcher, and VBS.
- Translated all remaining Finglish CLI/GUI/core log messages and comments to English.
- Launcher/VBS stale process cleanup now matches only this project's `font-gui.js` path; `build-portable.ps1` runs tests first, validates the launcher executable/version even without `csc.exe`, and enforces bundled font license files.
- Refreshed `docs/gui-preview.png` and expanded isolated regression coverage across runtime sanitizers, locks, atomic file replacement/rollback, safe `npx`, ASAR bounds, registry fallback, SemVer prereleases, HTTPS redirects, multi-install selection, process filtering, CSS escaping, dynamic GUI font faces, HTTP endpoints (including traversal & `409`), CLI `--save-only`, and scoped/shadow DOM updates.

## [1.10.3] - 2026-12-18
### Added
- CLI support for Region Fix in `font-patcher.js` (`--region-status`, `--region-patch`, `--region-restore`, `--region-path=<path>`).
- SHA-256 verification and `isValidUnpatchedAsarBackup()` safety checks on `app.asar` backups before restoring.
- Regression tests for registry-based `findAsarPath()`, `restorePatch()` update/backup guards, Semver tag sorting in `checkToolUpdate()`, `POST /api/region/path` synchronization, and CLI Region commands.
- `node --check region-patcher.js` to the `npm test` script.

### Fixed
- `findAsarPath()` now discovers custom Windows Antigravity installations via environment variables, Windows uninstall registry entries, standard folders, and `PATH`, matching `region-patcher.js`.
- `restorePatch()` refuses to overwrite an externally updated `app.asar` with an older backup, and the GUI disables the Restore button when `asarUpdated` is true.
- `sanitizeRuntimeRtl()` in injected Electron code now handles string values like `"false"`, `"off"`, `"ltr"`, and `"0"` consistently with `normalizeRtlMode()`, and `sanitizeRuntimeWeight()` supports named font weights.
- `checkToolUpdate()` tag fallback now fetches up to 20 tags and selects the highest Semver tag instead of relying on tag order.
- GUI `POST /api/region/path` now synchronizes `currentAsarPath` when `app.asar` exists alongside the selected installation, and GUI save/patch/restore responses refresh available fonts via a shared `syncStatusAndFonts()` helper.

### Changed
- Replaced the legacy `scripts/AntigravityLauncher.cs` with the full launcher source (Node.js 18+ version validation, stale `font-gui.js` process cleanup, non-zero exit code reporting, and `1.10.3.0` assembly metadata), compiled automatically by `scripts/build-portable.ps1` when `csc.exe` is available.

## [1.10.2] - 2026-12-18
### Fixed
- Windows uninstall registry discovery now reads the same lowercase keys it writes (`displayname`, `installlocation`, `displayicon`), so Antigravity installations registered in the registry are actually detected.
- Restoring `app.asar` now removes the backup file, so the tool reports the app as unpatched instead of showing a stale "outdated patch" state and leaving Restore enabled.
- Antigravity version is read directly from `app.asar` without requiring `@electron/asar`, so the Region tab shows the version even when the package is only available via npx.
- GUI refresh (`به‌روزرسانی`) now keeps unsaved form edits instead of silently resetting them to the saved config.
- Region tab uses an inline confirmation bar instead of the browser `window.confirm` dialog.
- Region status resolves the Antigravity resources directory for all supported `language_server.exe` layouts.
- User-facing core errors are now shown in Persian, consistent with the Region tab.

### Added
- Restored `scripts/build-portable.ps1` (portable ZIP builder), `.gitignore`, and `docs/gui-preview.png` (real GUI screenshot used by both READMEs).
- `scripts/build-portable.ps1` now also writes a `.sha256` checksum file next to the portable ZIP.
- `scripts/AntigravityLauncher.cs` source is tracked in the repository for reference.
- Regression tests for registry discovery, dependency-free ASAR reading/version detection, post-restore status, GUI patch/save/restore endpoints, and CLI smoke checks.

### Changed
- Renamed the project to **Antigravity Patcher** (dropped "UI" and the version from the folder name): the launcher is now `Antigravity Patcher.exe` (version metadata `1.10.2.0`), the script launcher is `Antigravity-Patcher.vbs`, the GUI title/CLI banner/package name are `antigravity-patcher`, and README links point to the renamed `RahmanTabeshan/Antigravity-Patcher` repository.
- README platform badge now clarifies that Region Fix is Windows x64 while font patching is cross-platform.

## [1.10.1] - 2026-12-17
### Changed
- Discover Antigravity installations from standard folders, Windows uninstall registry entries, and PATH.
- Read the installed Antigravity version from resources/app.asar and show it in the Region Fix status.
- Match the Region gate by instruction structure so stack displacement changes do not require a fixed byte offset.
- Compare detected builds when multiple Antigravity installations are present.

## [1.10.0] - 2026-12-09
### Added
- Added a dedicated Region Fix tab with automatic Antigravity detection, patch status, apply, and restore controls.
- Simplified Region Fix messages and removed technical file paths and backup details from the interface.
- Added a Windows GUI launcher to the portable release package; Node.js remains a system prerequisite and is not bundled.
- Updated the portable build to include `region-patcher.js`.

## [1.9.2] - 2026-12-04
### Changed
- Removed `node.exe` bundling from `Antigravity-UI-Patcher.vbs` and `scripts/build-portable.ps1` so the tool stays lightweight and requires system **Node.js 18+**, while `build-portable.ps1` continues bundling pre-installed `@electron/asar` for offline portable use.
- Moved `@electron/asar` to `dependencies` in `package.json`.
- Added `getAsarBackendStatus()` and `installAsarPackage()` in `font-core.js`, interactive `[Y/n]` / `--yes` / `--use-npx` handling in `font-patcher.js`, and GUI consent bar/confirmation (`#pkgMissingBar` + `POST /api/install-asar`) when `@electron/asar` is not installed locally.
- Updated `README.md` and `README.en.md` to clearly document the Node.js 18+ requirement and pre-bundled `@electron/asar` portable release.

## [1.9.1] - 2026-12-04
### Changed
- Set public release version to `1.9.1` (`patch schema v10`) for initial GitHub release.
- Added GitHub Releases update checker button (`بررسی آپدیت` / `GET /api/check-update`) and status indicator badge (`#updateBadge`) in the GUI header using `checkToolUpdate()` / `getRepositorySlug()` in `font-core.js`.
- Added a clear notice in both the GUI status panel and `README.md` / `README.en.md` reminding users to re-run the patch after every Antigravity IDE update.

## [5.9.1] - 2026-12-04
### Added
- Captured and embedded a live desktop GUI screenshot (`docs/gui-preview.png`) in both `README.md` and `README.en.md`.

## [5.9.0] - 2026-12-04
### Added
- English documentation in `README.en.md` with cross-links between `README.md` (Persian) and `README.en.md` (English), also bundled in `scripts/build-portable.ps1`.

### Changed
- Renamed `Antigravity-Font-UI.vbs` to `Antigravity-UI-Patcher.vbs` across documentation, portable build packaging, and tests.

## [5.8.0] - 2026-12-04
### Added
- Project documentation (`README.md`) and `MIT` `LICENSE` file for GitHub publishing.
- Portable `node.exe` / `runtime\node.exe` auto-detection fallback in `Antigravity-Font-UI.vbs`.
- Windows portable release packager script (`scripts/build-portable.ps1` and `npm run build:portable`) and `.gitignore` exclusions (`release/`, `runtime/`, `node.exe`).

## [5.7.1] - 2026-12-04
### Changed
- Styled `.link-btn` controls (`بررسی`, `تغییر مسیر`, `به‌روزرسانی`, `پوشه فونت`, `پیش‌فرض`) as crisp tactile bordered mini-buttons instead of plain text links.
- Replaced the `بازخوانی` button label with `به‌روزرسانی` and shortened wrapping labels (`پیش‌نمایش گفتگو`, `بررسی`, `وزن:`, `فاصله خط:`, `اندازه سریع:`, `جهت گفتگو`, `انتخاب فونت` count, top status badges, and action buttons) with `white-space: nowrap` to keep rows single-line.

## [5.7.0] - 2026-12-04
### Added
- Conversation line-height setting (`chatLineHeight`, default `1.65`, CLI `--line-height`, GUI presets `1.4` / `1.65` / `1.8` / `2.0`) applied exclusively inside the conversation window (`PATCH_SCHEMA_VERSION = 10`).
- Smart bidirectional `"auto"` direction mode (`unicode-bidi: plaintext`, `text-align: start`, and `dir="auto"` DOM syncing) alongside `false` (default) and `true` (`RTL`) for both conversation window (`chatRtl`) and chat input composer (`chatInputRtl`).
- GUI quick actions for font reload (`بازخوانی`), opening the local fonts directory (`پوشه فونت` via `POST /api/open-fonts`), and restoring default settings (`پیش‌فرض` / `resetToDefaults()`).

## [5.6.0] - 2026-12-04
### Added
- Live Antigravity running-process detection (`checkAntigravityRunning()`, `parseTasklistPids()`) in `font-core.js`, `font-patcher.js --status`, and `font-gui.js` (`/api/status`, `/api/patch`, `/api/restore`, plus a `بررسی وضعیت` refresh button), blocking patch/restore with `409 Conflict` while Antigravity holds a file lock on `app.asar`.
- Integrated project test suite (`test/run-tests.js`) wired directly to `npm test`.

### Fixed
- Replaced deprecated `wmic` command in `Antigravity-Font-UI.vbs` with PowerShell `Get-CimInstance Win32_Process` / `Stop-Process` for compatibility with modern Windows 11 builds.

## [5.5.0] - 2026-12-04
### Changed
- Separated conversation window RTL (`chatRtl`, `--rtl` / `--no-rtl`) from chat input composer RTL (`chatInputRtl`, `--input-rtl` / `--no-input-rtl`) across `font-core.js` (`PATCH_SCHEMA_VERSION = 9`), `font-patcher.js`, and `font-gui.js`.
- Added two side-by-side RTL switches (`chatRtlToggle` and `chatInputRtlToggle`) and an independent composer preview box (`#previewInput`) inside `.preview-chat`.

## [5.4.0] - 2026-12-04
### Added
- User-selectable font weight (`uiFontWeight`) across GUI, CLI (`--weight`), and Electron patch (`PATCH_SCHEMA_VERSION = 8`).
- Interactive weight preview & selector bar (`.weight-options` / `.weight-chip`) inside the GUI conversation preview, rendering every available weight (`400`, `500`, `600`, `700`) of the selected font family live and updating card samples and preview text in real time.
- `getFontWeightsByFamily()` and `normalizeFontWeight()` in `font-core.js`, exposed via `/api/status` and `/api/fonts`.

## [5.3.0] - 2026-12-04
### Changed
- Added three SIL OFL 1.1 open-source Persian/Arabic UI font families as free alternatives to commercial Persian typefaces: `Samim` (similar to IRANSans), `IBMPlexSansArabic` (similar to IRANYekan), and `Mikhak` (similar to Yekan Bakh), plus explicit weight/family mappings in `font-core.js`.
- Added automatic fallback in the GUI when a previously saved `uiFont` (such as the removed `Sahel-FD`) is no longer present, and improved long font card title handling (`text-overflow: ellipsis`, `max-height: 245px` on `.font-grid`).

### Removed
- Removed the `Sahel-FD` (Farsi Digits) font directory and its family special-case mapping.

## [5.2.1] - 2026-12-04
### Changed
- Widened the GUI card to `min(1024px, 100%)` using a horizontal two-column layout (`.main-grid` with `.col-controls` and `.col-preview`) and a 3-column `.font-grid` so controls, preview, and action buttons fit on desktop screens without vertical page scrolling, with responsive fallbacks at `860px` and `520px`.
- Moved `.toast` notifications to a fixed overlay so status messages do not expand card height or trigger page scrolling.

## [5.2.0] - 2026-12-04

### Added
- Conversation RTL toggle (`chatRtl`, `schema v7`) in GUI (`#chatRtlToggle`) and CLI (`--rtl` / `--no-rtl`) to align conversation Q&A text and prompt input right-to-left while keeping code blocks, inline code (`unicode-bidi: isolate`), Monaco editor, terminal, and toolbars left-to-right.
- Live RTL/LTR alignment preview inside the GUI chat preview box.

### Changed
- Enforced English/Latin digits (`lang="en"`, `dir="ltr"`, `lining-nums`) on the GUI font size input and numeric labels.

## [5.1.1] - 2026-12-04

### Changed
- Auto-dismiss GUI success/error toast messages after 5 seconds and clear previous messages on subsequent font/size edits.

## [5.1.0] - 2026-12-04

### Changed
- Redesigned GUI (`font-gui.js`) for a cleaner, more intuitive user experience without clutter:
  - Replaced overlapping dropdown with visual selectable font cards showing live typography samples per font (with automatic search bar when > 8 fonts exist).
  - Added interactive size slider, `-` / `+` stepper buttons, and quick preset chips (`13px`–`18px`).
  - Upgraded live preview into a mini chat conversation preview (user prompt + model response + inline code).
  - Added contextual primary/secondary action emphasis based on patch status, unsaved-changes indicator, inline non-blocking confirmation bar, and dismissible status toast.

## [5.0.0] - 2026-12-04

### Changed
- **Global font + conversation-only font size (`schema v6`)**: Selected UI font now applies across the entire Antigravity UI (while preserving code/editor/terminal/icons), whereas the custom `font-size` applies automatically only to the conversation window.
- Built-in Antigravity conversation selectors (`[data-testid="agent-input-box"]`, `[id="antigravity.agentSidePanelInputBox"]`, `.surface-composer-card`, `.interactive-session`, `[class*="cascade"]`, etc.) plus automatic DOM pane tagging (`data-ag-chat-pane="1"`) with a debounced `MutationObserver` and Shadow DOM syncing.
- Simplified GUI and CLI by removing manual scope, selector, URL filter, and inspect clutter from the interface.

### Removed
- Manual `--scope`, `--chat-selector`, `--chat-url`, and `--inspect*` CLI options and GUI advanced boxes (`patch:chat` npm script removed).

## [4.0.0] - 2026-12-04

### Added
- Shared core module (`font-core.js`) unifying CLI (`font-patcher.js`) and GUI (`font-gui.js`).
- Standard Semantic Versioning (`package.json`, `APP_VERSION`, `PATCH_SCHEMA_VERSION`, CLI `--version`, GUI `/api/version`, and `CHANGELOG.md`).
- Automatic detection of Antigravity `app.asar` updates (`asarUpdated` via `patchedAsarSize` tracking) with automatic backup refresh on re-patch.
- Curated, categorized `fonts/` directories (`Vazirmatn`, `Estedad`, `NotoSansArabic`, `Sahel`, `Sahel-FD`, `Shabnam`), including downloaded `Vazirmatn-Regular.ttf` (`v33.003`), `NotoSansArabic-SemiBold.ttf` (`v2.013`), `Shabnam` (`v5.0.1`), and `Estedad` (`v8.5`).
- Safe temporary archive packing (`app.asar.tmp`), GUI Restore support (`POST /api/restore`), and `127.0.0.1` loopback binding with path traversal protection.

### Changed
- Font selectors across CLI and GUI display clean font family names without weight suffixes.
- CSS rules protect `.monaco-editor`, `.xterm`, inline/block code, headings (`h1`–`h6`), and icons from unwanted overrides.

### Removed
- Display/thin/variable font weights unnecessary for UI readability (`Thin`, `ExtraLight`, `Light`, `ExtraBold`, `Black`, `Sahel-VF.ttf`).

## [3.0.0]

### Added
- Initial local-only GUI (`font-gui.js`) and CLI (`font-patcher.js`) baseline prior to `font-core.js` unification.
