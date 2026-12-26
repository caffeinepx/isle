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
lists and for keys this branch removed. Then drop the upstream features listed under "Removed from upstream".
- On an upstream merge, keep this branch's `README.md` and `docs/personal/`. Do not take upstream's README over the fork showcase.

Notes:
- Node 26 rejects CI's `--experimental-default-type=module` flag. Use the plain `node --test` command above.
- This eslint error is known and belongs to this branch, not to the merge: `no-useless-assignment` in
  `src/pages/weather.js`. A merge must not add any more.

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

### GNOME Shell colour for the island (`appearance` = `isle` | `shell`)
- Island only. `src/shellColour.js` reads the theme's `#panel` background through a throwaway `St.Widget`
  (`name: 'panel'`), never the theme, its stylesheet or `Main.panel`; it re-reads on `St.ThemeContext` `changed`.
  `controller.js` `_syncTheme` passes it to `Theme.setShellFill`. A see-through result gives Isle's black.
- The top bar is upstream's: `shell.js` and the top-bar rows in `prefs.js` ignore `appearance`. The old `ownsBar`, the
  `top-bar-mac` key and `shellTheme.js` (CSS injection, icon tinting) are gone; do not bring them back.
- `controller.js` `_syncTheme` keeps this branch's body. Its watched keys are `appearance`, `glass` and
  `glass-color-opacity`, plus upstream's own watches such as `page-order` beside them.

### Liquid Glass island
- The island's glass is drawn by Liquid Glass's renderer (github.com/ryohsuke1231/liquid-glass, MIT). It is copied as
  built JS into `src/liquidGlass/`, with `NOTICE-liquid-glass.txt`. Isle's own files there are `islandGlass.js` (the
  adapter), `settings.js` (frozen values) and `diagnostics.js` (a stub). The copied files are excluded from eslint.
- `island.js` uses `IslandGlass`, **not** upstream's `GlassBackdrop`/`ShapeMask`. Take `glass.js` from upstream
  wholesale (unused by the island, but harmless), and keep `island.js` on `IslandGlass`.
- `island.js` keeps `lowestActor`: the liquid-glass sibling when that is under the island, else the island.
  `controller.js` `_keepAbovePanel` uses it to put the top bar below the island. Without it the extension fails
  to start. Upstream's `lowestActor` is the Blur My Shell popup blur; do not restore that path on the island.
- `theme.js` is this branch's: the clear glass tone is identity (no luminance band). The island has no `blur` fields.
  `Theme.blur()` is only Blur My Shell's followed blur for Quick Settings opened from the island.
- Keys: `glass` (switch) and `glass-color-opacity` (slider, shell colour only). **Removed:** `glass-tint`,
  `glass-strength`, `glass-refraction`, `glass-top-bar`. Do not bring them back from upstream.
- Glass is island-only: if upstream reintroduces glass or blur on the top bar, leave it out. `glass.js` clones
  `Main.panel`, not `panelBox`, because Blur my Shell's panel blur flickers when copied.
- The separate Liquid Glass extension must stay off: its Isle hook hides the island's first child.
- The glass outline follows the island: a notch with shoulders, or a pill round at all four corners.
- With glass on, Home cards and System cards are a lighter pane of the same glass: a hairline and a see-through
  fill. This holds when Appearance is GNOME Shell too. `isle-translucent` stays off in shell mode, because that
  class forces Isle's whites; `controller.js` `_styleIsland` adds `isle-glass-cards` whenever glass is on, and
  `stylesheet.css` paints those cards from that class. Keep both.

### Other
- Sun/moon world clocks on the Calendar page.
- Page flipping by any unused scroll or a sideways swipe (`expanded.js`), instead of upstream's header-only flip.
- The media page's shallower wash, as a `wash` uniform in the shape shader.

### Emoji & GIFs page
- `src/pages/emoji.js`, `src/emojiData.js` (offline Unicode emoji dataset with skin tones and search), `src/giphyRules.js` (Giphy search URL, response parsing, masonry layout, favorite GIF persistence).
- Registered everywhere a page list exists:
  - `src/pageOrder.js`: `DEFAULT_ORDER`, with 'emoji' after 'weather'. Keep `tests/extension/pageOrder.test.js` and `tests/extension/homeRules.test.js` in step.
  - `expanded.js`: `TABS.emoji` (custom `isle-emoji` / `isle-emoji-fill`).
  - `controller.js`: `_pageMakers()` and `SHORTCUT_PAGES`.
  - `textSize.js`: the list of pages that count toward header width.
  - `prefs.js`: `PAGES`, plus the Emoji & GIFs group (height slider and Giphy API key).
  - The gschema: `shortcut-emoji`, `giphy-api-key` (default ''), `emoji-skin-tone`, `recent-emojis`, `emoji-extra-height`.
- Custom icons in `icons/`: `isle-emoji.svg`, `isle-emoji-fill.svg`, `isle-gif.svg`, `isle-star.svg`, `isle-star-fill.svg`, `isle-gif-link.svg`.
- Favorite GIFs persist in `~/.local/share/isle/favorite-gifs.json`. Never commit a Giphy API key; the schema default stays empty.
- Keyboard and notification fixes in `controller.js`: do not take the keyboard modal unless the island is expanded or the voice assistant is open, and drop key focus inside the island when it closes. The Emoji search does not release the keyboard on a transient focus-out while the page is active, so an incoming notification does not collapse the open island into a notification peek or leave the grab stuck.
- When upstream adds a new list of page names, add `emoji` to it.

### GSConnect Phone Dashboard page (`gsconnect`, tab label `Phone`)
- `src/pages/gsconnect.js`, `src/gsconnect.js` (soft-dependency D-Bus client for GSConnect 74 + `org.mpris.MediaPlayer2.GSConnect.*` watcher), `src/gsconnectRules.js`, and `tests/extension/gsconnect.test.js`. Leave upstream’s unused `src/pages/phone.js` (`call` tab) untouched.
- Registered everywhere a page list exists:
  - `src/pageOrder.js`: `DEFAULT_ORDER`, with `gsconnect` after `emoji`. Keep `tests/extension/pageOrder.test.js` and `tests/extension/homeRules.test.js` in step.
  - `expanded.js`: `TABS.gsconnect` (`isle-smartphone` / `isle-smartphone-fill`).
  - `controller.js`: `_pageMakers()`, `SHORTCUT_PAGES`, `GSConnectClient` lifecycle, and `SetSeparatePhoneMedia` sync.
  - `textSize.js`, `prefs.js` (`PAGES` + `Phone (GSConnect)` group), and the gschema (`shortcut-gsconnect`, `gsconnect-route-notifications`, `gsconnect-separate-media`, `gsconnect-show-media`, `gsconnect-show-clipboard`, `gsconnect-show-share`, `gsconnect-show-notifications`, `gsconnect-extra-height`, `gsconnect-left-split`).
- Custom icons in `icons/`: `isle-smartphone*.svg`, `isle-phone-hero.svg`, `isle-phone-ring*.svg`, `isle-phone-ping*.svg`, `isle-phone-sms*.svg`, `isle-phone-files*.svg`, `isle-phone-clipboard.svg`, `isle-share-file.svg`, `isle-status-connected.svg`, `isle-status-offline.svg`, `isle-phone-battery*.svg`.
- Notification & media separation:
  - `src/notifications.js` keeps GSConnect device notifications out of Isle’s system Notifications tab while still emitting the normal heads-up island peek (which opens the Phone page).
  - `crates/isle-daemon/src/media/mod.rs` and `mpris.rs` exclude `org.mpris.MediaPlayer2.GSConnect.*` from system Media when `gsconnect-separate-media` is true; `src/compact.js` still feeds playing phone media into the collapsed top pill using Isle’s compact media settings when system media is not playing.
- When upstream adds a new list of page names, add `gsconnect` to it.

### Lyrics from four sources (daemon + extension)
- `crates/isle-daemon/src/media/lyrics/`: `mod.rs` plus `unison.rs`, `lrcred.rs`, `lrclib.rs` and `kugou.rs`, tried
  in that order. They replace upstream's single `media/lyrics.rs`. TTML parsing lives in `crates/isle-core/src/ttml.rs`.
- The lyrics' source button (`.isle-lyrics-source` in `stylesheet.css`, in `pages/media.js`) sits beside upstream's
  lyrics pin. If upstream changes `media/lyrics.rs`, port the change into `lyrics/mod.rs` instead of restoring the file.
- Because of these, the installed `isled` must be built from `personal`
  (`cargo build --release --locked -p isle-daemon`). Upstream's release binary or installer lacks them.
- The gschema keeps this branch's `island-theme` migration text.

## Removed from upstream

These 1.9 features stay out of `personal`. A future merge from `origin/main` must drop them again, including their
prefs rows, schema keys, controller wiring, CSS, tests, and source files if upstream reintroduces them.

- **Isle's top bar (items and menus).** Isle's menu, app name, Window menu, workspaces, assistant sparkle, and Isle's
  clock in the bar (`barItems.js`, `top-bar-items` and the per-item keys, `top-bar-clock`, `top-bar-clock-shows`,
  `island-clock-with-bar`). GNOME's own top bar stays. Keep **Hide the top bar** (`standalone-island`) and the
  existing top-bar colour and opacity settings (`top-bar-color`, `top-bar-tone`, `top-bar-opacity`, `top-bar-style`,
  `top-bar-black-with-windows`, `top-bar-dark-text`). Keep the island and the island clock.
- **Isle's dock.** Settings Dock group and the runtime dock (`dock.js`, `dockRules.js`, `dock-*` schema keys,
  controller construction and destroy).
- **Blur the overview's background.** `overview-blur`, `overviewBlur.js`, and its Settings row.

`glass-tint` came back with those dock and bar-menu looks; keep it removed. Follow Blur My Shell and `menuGlass.js`
stay for the top bar colour and Quick Settings opened from the island when the bar is hidden.

## Installing into a running session (danger)

Never `cp -r gnome-extension/.` over `~/.local/share/gnome-shell/extensions/isle@zickrian.github.io/`. The repo's
git-ignored `schemas/gschemas.compiled` is stale. Overwriting the installed file in place while GNOME Shell has it
memory-mapped crashes the session and logs the user out. Copy only the changed `.js`/`.css` files, then run
`glib-compile-schemas` on the installed `schemas/` folder, which replaces the file atomically. A logout loads the new code.
