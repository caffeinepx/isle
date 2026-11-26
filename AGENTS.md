# AGENTS.md: the `personal` branch

This repository is a personal fork of Isle. Its branches:

| Branch / remote | What it is |
|---|---|
| `origin` → `zickrian/isle` | Upstream. `origin/main` is the release line. |
| `caffeinepx` → `caffeinepx/isle` | This fork. `personal` is published here. |
| `personal` | Upstream plus the features below. **Work and merge here.** |

## Pulling an upstream release

`personal` is published, so **merge, never rebase**:

```sh
git stash                      # if there is uncommitted work
git fetch origin
git merge --no-ff --no-commit origin/main
# resolve conflicts along the lines of "What to keep" below
node --test tests/extension/*.test.js
npx eslint gnome-extension
glib-compile-schemas --strict --dry-run gnome-extension/schemas
git commit                     # "Merge upstream X.Y.Z into the personal Isle"
git stash pop
git push caffeinepx personal
```

Expect conflicts in `theme.js`, `controller.js` (`_syncTheme` and the settings watches), `shell.js` (`_applyStyle` and the
bar's colour), `prefs.js` (the Appearance group), `expanded.js` (scrolling), `stylesheet.css` and the gschema.
Auto-merged code can break too, even with no conflict. After each merge, grep the upstream diff for hard-coded page
lists and for keys this branch removed.

Notes:
- Node 26 rejects CI's `--experimental-default-type=module` flag. Use the plain `node --test` command above.
- These eslint errors are known and belong to this branch, not to the merge: `no-useless-assignment` in
  `src/shellTheme.js`, `src/pages/weather.js`, and an unused `lookup` in `shellTheme.js`. A merge must not add any more.

## What `personal` adds (keep all of it)

### Weather page
- `src/pages/weather.js`, `src/weatherArt.js`, `src/weatherScene.js`. Cities come from GNOME Weather.
- Registered everywhere upstream keeps a list of pages:
  - `controller.js`: `_pageMakers()` (after Calendar) and `SHORTCUT_PAGES`
  - `expanded.js`: `TABS.weather`
  - `prefs.js`: `PAGES` and the Weather group (`weather-layout`)
  - `src/pageOrder.js`: `DEFAULT_ORDER`, with `'weather'` after `'calendar'`. **Without this, the Weather tab and its
    Settings row disappear.** Keep `tests/extension/pageOrder.test.js` and the `page-order` key's description in step.
  - The gschema: `weather-*` keys and `shortcut-weather`.
- When upstream adds a new list of page names, add `weather` to it.

### GNOME Shell colours (`appearance` = `isle` | `shell`)
- `src/shellTheme.js` reads the shell theme's colours for the island.
- `shell.js`: `ownsBar` (appearance ≠ `shell`) gates everything Isle does to the top bar: the style classes, `_atTop`,
  `_color`, the window watch and black beside windows. Upstream's `colors` getter is
  `this.ownsBar && top-bar-color`, so any upstream check of `this.colors` also respects the shell look.
- `prefs.js`: the top-bar rows (Colour the top bar, Top bar, Black beside windows, Compact top bar) show only while
  Isle owns the bar (`syncBarRows`). Add new top-bar rows from upstream to that list.
- `controller.js` `_syncTheme` keeps this branch's body. Its watched keys are `appearance`, `glass` and
  `glass-color-opacity`, plus upstream's own watches such as `page-order` beside them.

### Liquid Glass island
- The island's glass is drawn by Liquid Glass's renderer (github.com/ryohsuke1231/liquid-glass, MIT). It is copied as
  built JS into `src/liquidGlass/`, with `NOTICE-liquid-glass.txt`. Isle's own files there are `islandGlass.js` (the
  adapter), `settings.js` (frozen values) and `diagnostics.js` (a stub). The copied files are excluded from eslint.
- `island.js` uses `IslandGlass`, **not** upstream's `GlassBackdrop`/`ShapeMask`. Take `glass.js` from upstream
  wholesale (unused by the island, but harmless), and keep `island.js` on `IslandGlass`.
- `theme.js` is this branch's: the clear glass tone is identity (no luminance band), there are no `blur` fields and
  there is no `Theme.blur()`.
- Keys: `glass` (switch) and `glass-color-opacity` (slider, shell colour only). **Removed:** `glass-tint`,
  `glass-strength`, `glass-refraction`, `glass-top-bar`. Do not bring them back from upstream.
- Glass is island-only: if upstream reintroduces glass or blur on the top bar, leave it out. `glass.js` clones
  `Main.panel`, not `panelBox`, because Blur my Shell's panel blur flickers when copied.
- The separate Liquid Glass extension must stay off: its Isle hook hides the island's first child.
- Known gap: the glass outline is a notch and doesn't match upstream's Pill shape.

### Other
- Sun/moon world clocks on the Calendar page.
- Page flipping by any unused scroll or a sideways swipe (`expanded.js`), instead of upstream's header-only flip.
- The media page's shallower wash, as a `wash` uniform in the shape shader.

### Lyrics from four sources (daemon + extension)
- `crates/isle-daemon/src/media/lyrics/`: `mod.rs` plus `unison.rs`, `lrcred.rs`, `lrclib.rs` and `kugou.rs`, tried
  in that order. They replace upstream's single `media/lyrics.rs`. TTML parsing lives in `crates/isle-core/src/ttml.rs`.
- The lyrics' source button (`.isle-lyrics-source` in `stylesheet.css`, in `pages/media.js`) sits beside upstream's
  lyrics pin. If upstream changes `media/lyrics.rs`, port the change into `lyrics/mod.rs` instead of restoring the file.
- Because of these, the installed `isled` must be built from `personal`
  (`cargo build --release --locked -p isle-daemon`). Upstream's release binary or installer lacks them.
- The gschema keeps this branch's `island-theme` migration text.

## Installing into a running session (danger)

Never `cp -r gnome-extension/.` over `~/.local/share/gnome-shell/extensions/isle@zickrian.github.io/`. The repo's
git-ignored `schemas/gschemas.compiled` is stale. Overwriting the installed file in place while GNOME Shell has it
memory-mapped crashes the session and logs the user out. Copy only the changed `.js`/`.css` files, then run
`glib-compile-schemas` on the installed `schemas/` folder, which replaces the file atomically. A logout loads the new code.
