# Changelog

All notable changes to `hyper-windowtint` will be documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.0] - 2026-12-28

Restart Hyper after updating. Until then, open windows run the old half of
the plugin, which doesn't understand the new messages: new tabs get a color
that doesn't match their project, and `cd` changes nothing.

With the default palette, the first 12 projects you open after starting Hyper
get the same colors as in 0.3.10, if you open them in the same order. After
that colors can differ, see "Colors run out later" below.

### Fixed
- `palette` and `glow: false` did nothing. They work now, and so do changes
  to any option when you save `~/.hyper.js`. If you have either in your config
  already, your windows will look different after this update.
- View > Reload (Cmd+Shift+R) no longer gives open tabs random colors.
- Updating plugins no longer makes Hyper forget every project's color.
- Colors run out later. Every folder ever visited used one up. Now, once all
  colors have been handed out, a new project takes the one that no open tab
  has used for the longest time.
- A new tab is no longer painted in a wrong color first.
- Folders with `%`, `#` or `?` in their name are recognized.
- A folder on another computer, over ssh, no longer gets the color of the
  local folder with the same path. IP addresses are compared whole.
- Going from a slow folder to a fast one could end on the slow one's color.
- `git init` and `git clone` are noticed in folders visited before.
- `~/notes` and `~/notes/` are one project.
- A report with an impossibly long path is ignored. Looking for `.git` in it
  could keep Hyper busy for minutes.
- The search for `.git` stops at the home folder also when that is a link.
- On Windows, a `\\server\share` path in a shell's report is no longer looked
  up. Not tested on Windows.
- Other plugins that listen for OSC 7 get it too.
- `borderWidth` takes a number, including `0`. A value that isn't a length
  falls back to `3px`; it used to remove the border and the glow.
- Quotes and backslashes in a palette name no longer break the badge.
- README: the bash snippet hid the last exit code from the rest of
  `PROMPT_COMMAND`. All three snippets now percent-encode the folder.

### Changed
- `palette` takes 3-digit colors such as `#f00`, colors without the `#`, and
  entries without a name. Entries it can't use give a warning on the console.
- A folder without `.git` that you open through a link counts as the folder
  the link points to. Its color can differ from 0.3.10.
- `engines` asks for Hyper 3.1.0. Version 3.0 never could load the plugin.
- README corrected: colors are not random, most prompts do not send OSC 7
  (fish 4 and oh-my-zsh do), and there is no colored line in the tab bar apart
  from the window border.

### Removed
- A CSS rule for the tab bar's top line that never drew anything.

### Added
- Tests (`npm test`) and a GitHub Actions workflow that runs them on Linux and
  macOS. They use a stand-in for Hyper. This version has not been run in a
  real Hyper window yet.

## [0.3.10] - 2026-06-28

### Changed
- Each new project gets the unused color whose hue is farthest from the ones
  in use. Before, similar colors such as several blues could end up side by
  side.

## [0.3.9] - 2026-06-22

### Fixed
- The search for an unused color is never skipped. Once all 12 are taken, a
  project's repeated color is worked out from its path, so it stays the same
  instead of changing between attempts.
- The search for `.git` stops at the home folder.

## [0.3.8] - 2026-05-16

### Changed
- `package.json` description rewritten from "Give Hyper terminal tabs
  distinct color tints…" to "Color every Hyper terminal window based on
  its active project folder…" — aligning the npm-displayed copy with the
  v0.3.7 README pass that moved framing from per-tab to per-window. No
  code change; this release exists only to refresh the description that
  appears on npmjs.com.

## [0.3.7] - 2026-05-16

### Changed
- README accuracy pass. Reframed the description from "every window/tab"
  to "every window" — the visible color signal lives on the window (whichever
  tab is currently active), not on individual tabs. Project-grouping rules
  rephrased to reflect the same. Added per-tab outlines for inactive tabs
  as an explicit roadmap item with the technical reason it's deferred.

## [0.3.6] - 2026-05-16

### Changed
- README now shows a real screenshot of four Hyper windows in four projects
  (`docs/demo-hero.png`) instead of the placeholder. Image is referenced via
  full GitHub raw URL so it renders on both github.com and npmjs.com.

## [0.3.5] - 2026-05-16

### Fixed
- Color collisions across projects. Previously every project root got an
  independent random seed, and two random seeds could hash to the same
  palette index — so two unrelated projects regularly came out the same
  color. `seedForProjectRoot` now tracks which palette indices are in use
  by other active projects and rolls candidate seeds until it finds one
  that hashes to an unused slot. The first 12 distinct project roots in
  a Hyper session are now guaranteed to get 12 distinct colors; only
  projects 13+ have to collide.
  (Note added later: this was not a guarantee. Every folder visited counted
  as a project, closed ones too, and a custom `palette` was ignored.)

## [0.3.4] - 2026-05-16

### Changed
- README now references real screenshots in `docs/` instead of a placeholder.

### Removed
- Dead code left over from 0.3.3's `decorateTab` removal: the `uidToColor`
  map, the `tintVersion` counter and its `WINDOWTINT_COLOR_CHANGE` dispatch,
  and the `reduceUI` export. None affected runtime; they only existed to
  feed the now-removed per-tab decorations. `index.js` drops from 647 to 622
  lines.

## [0.3.3] - 2026-05-16

### Changed
- Corner color-name badge now defaults to **off**. Opt back in with
  `config.windowTint.showBadge: true` in `~/.hyper.js`.

### Removed
- The bottom underline accent and the left/right edge stripes that 0.3.2
  added via `decorateTab`'s `customChildrenBefore`. Hyper 3.x's Tab
  component does not render plugin-injected children, so these decorations
  were never actually painting on most users' screens. The `decorateTab`,
  `getTabProps`, and `mapHeaderState` exports have been removed entirely
  since they only served those non-rendering decorations.
- The dead-code path that depended on those exports.

### Note
- The window-level signals — colored window border, top line in the tab
  bar, and the active-tab background gradient — all still work and remain
  the primary at-a-glance project indicator. Per-tab outlines for inactive
  tabs are deferred to a future release pending a different mechanism
  (likely a renderer-side DOM observer) that bypasses Hyper's prop-dropping.

## [0.3.2] - 2026-05-16

### Added
- Colored side stripes on each tab. Each tab now renders a 3–4px full-height
  bar on its left and right edge in the tab's project color, so the boundary
  between two tabs visibly shows both projects' colors. Tab colors are now
  legible at a glance without making a tab active.

## [0.3.1] - 2026-05-16

### Fixed
- Critical: plugin CSS no longer overrides `.hyper_main`'s `position: fixed`.
  In 0.3.0 the plugin added `position: relative`, which Hyper's CSS-in-JS
  scoping elevated to higher specificity than Hyper's own rule. `.hyper_main`
  then collapsed to its content-height (~2px) and the entire terminal area
  rendered as an unusable black rectangle (visible tint border + corner badge,
  but no tabs and no terminal canvas). The border is now drawn as an inset
  `box-shadow` directly on `.hyper_main` without touching `position`, so the
  fixed-positioning context from Hyper is preserved.

## [0.3.0] - 2026-05-16

### Added
- Project-group color assignment: tabs whose cwd resolves to the same `.git`
  root share a color for the current Hyper run.
- Live retint on `cd` for shells that emit OSC 7 cwd reports.
- Optional corner badge showing the current color name (`showBadge`).
- Optional inner glow (`glow`).
- Custom palette support with strict per-entry validation
  (non-empty `name`, 6- or 8-digit hex).
- Shell helper snippets (zsh / bash) in the README for shells that do not
  emit OSC 7 by default.

### Changed
- Color assignment is now ephemeral per Hyper main-process lifetime, not
  permanent per project.
- Project root resolution moved off the synchronous session-spawn path
  using `fs.promises`.
- Tab accents are prop-driven through `mapHeaderState`, `getTabProps`, and
  `decorateTab` instead of DOM query hacks.
- `win.rpc.emit` wrapper and `windowtint:cwd-change` listener are now
  restored / removed on `onUnload`.
- Renderer-side `windowtint:session-seed` listener removal is more
  defensive about which method Hyper exposes (`removeListener` / `off`).

### Fixed
- 8-digit hex colors in a user-supplied palette no longer produce invalid
  10-character color strings when composing glow/tab-bg/box-shadow.
- Listener removal in `onUnload` no longer assumes `rpc.emitter` —
  falls back across `rpc.removeListener`, `rpc.off`, `rpc.emitter.removeListener`.
- `parseOsc7Cwd` no longer throws when `process` is undefined in renderers
  with Electron contextIsolation enabled.
- Various silent error swallowing on the main side so a single bad cwd
  lookup cannot crash session spawn.

## [0.1.0]

### Added
- Initial release. Each session UID got a stable, deterministic color
  for its lifetime, drawn from a fixed palette.
