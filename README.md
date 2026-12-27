<div align="center">

<img src="icon.png" width="120" alt="Isle icon">

# Isle

**A personal fork of the notch-style island for GNOME.**

<a href="LICENSE"><img alt="GPL-3.0 license" src="https://img.shields.io/github/license/caffeinepx/isle"></a>
<img alt="GNOME" src="https://img.shields.io/badge/platform-GNOME-4A86CF?logo=gnome&logoColor=white">
<img alt="GNOME Shell 46–51" src="https://img.shields.io/badge/GNOME%20Shell-46%E2%80%9351-4A86CF">
<img alt="Rust" src="https://img.shields.io/badge/built%20with-Rust-DEA584?logo=rust&logoColor=black">
<img alt="GJS" src="https://img.shields.io/badge/GJS-extension-F7DF1E?logo=javascript&logoColor=black">
<img alt="personal branch" src="https://img.shields.io/badge/branch-personal-4A86CF">

</div>

Caffeine's personal fork of [Isle](https://github.com/zickrian/isle), on the `personal` branch. Built on upstream 1.9.2, with custom pages, visual tweaks, and daemon upgrades.

This branch is [caffeinepx/isle](https://github.com/caffeinepx/isle) (`personal`). For standard Isle features, settings, and documentation, see upstream [zickrian/isle](https://github.com/zickrian/isle).

[Showcase](#showcase) · [What's added](#whats-added-in-personal) · [Removed from upstream](#intentionally-removed-from-upstream) · [Building](#building--installing-this-fork) · [License](#license)

## Showcase

<table>
<tr>
<td width="50%" align="center"><img src="docs/personal/phone-dashboard.png" alt="Phone page: Pixel 9 status bar with a green connected check, 4G and 55% battery, Ring, Ping, SMS and Files, phone media for Photograph by Ed Sheeran, Clipboard Push and Pull, Quick Share, and Phone Notifications with one CafeCord message" width="100%"><br><sub>Phone Dashboard (GSConnect): device status, Ring / Ping / SMS / Files, phone media, Clipboard and Quick Share, and Phone Notifications</sub></td>
<td width="50%" align="center"><img src="docs/personal/weather.png" alt="Weather page: Calgary at -2.0 °C with broken clouds, and Giurgiu at 7.0 °C with light rain, plus a settings gear" width="100%"><br><sub>Weather: Calgary, broken clouds, −2.0 °C, and Giurgiu, light rain, 7.0 °C</sub></td>
</tr>
<tr>
<td width="50%" align="center"><img src="docs/personal/emoji-picker.png" alt="Emoji page: search field, skin-tone picker, GIF toggle, category chips, a Recent row, and a Smileys and Emotion grid" width="100%"><br><sub>Emoji: offline picker with search, skin tone, categories, and recents</sub></td>
<td width="50%" align="center"><img src="docs/personal/gif-favorites.png" alt="GIFs view: Search Giphy field and a masonry of saved Favorites" width="100%"><br><sub>GIFs: Favorites in a masonry layout under Giphy search</sub></td>
</tr>
<tr>
<td colspan="2" align="center"><img src="docs/personal/liquid-glass.png" alt="Music page with nothing playing, drawn as translucent liquid glass so the mountain wallpaper shows through the island" width="80%"><br><sub>Liquid Glass: the Music page, with the wallpaper visible through the island</sub></td>
</tr>
</table>

GNOME Shell colour matching (`appearance = shell`). The island takes the top bar's `#panel` colour:

<table>
<tr>
<td width="50%" align="center"><img src="docs/personal/shell-color-adwaita.png" alt="Notifications page, empty, with a dark island that matches the dark top bar" width="100%"><br><sub>Adwaita: dark island, matching the dark top bar</sub></td>
<td width="50%" align="center"><img src="docs/personal/shell-color-macthoe.png" alt="Notifications page, empty, with a light grey translucent island that matches the light top bar" width="100%"><br><sub>macthoe: light translucent island, matching the light top bar</sub></td>
</tr>
<tr>
<td width="50%" align="center"><img src="docs/personal/shell-color-catppuccin.png" alt="Music page with nothing playing, island and top bar both tinted purple" width="100%"><br><sub>Catppuccin: purple island, matching the purple top bar</sub></td>
<td width="50%" align="center"><img src="docs/personal/shell-color-lycia.png" alt="Music page with nothing playing, dark island matching the dark top bar" width="100%"><br><sub>Lycia: dark island, matching the dark top bar</sub></td>
</tr>
</table>

## What's added in `personal`

### Phone Dashboard (GSConnect)

- Windows Phone Link-inspired top command bar and a split workspace.
- Live battery, signal, 4G, and connection status.
- Ring, Ping, SMS, and Files actions.
- Clipboard Push and Pull, and Quick Share file sending.
- Phone notifications kept separate from system notifications, with synced dismiss, inline reply, and heads-up island peeks.
- Phone media kept separate, with an ambient album wash and playback on the collapsed top pill.
- Customizable column split and height sliders.
- Soft D-Bus dependency on GSConnect.

### Emoji & GIFs

- Offline Unicode emoji picker with persistent skin tones and recents.
- Animated Giphy search with infinite-scroll pagination and a masonry layout.
- Hover-only gold Favorites and Copy Link, and persistent Favorites.
- Customizable height, and a setting for your own Giphy API key.

### Weather

- Cities from GNOME Weather, with custom weather art and scenes, and layout settings.

### Visual and interaction upgrades

- Liquid Glass island renderer ([ryohsuke1231/liquid-glass](https://github.com/ryohsuke1231/liquid-glass), MIT).
- GNOME Shell `#panel` colour matching (`appearance = shell`).
- Lighter glass cards, and a shallower media wash.
- Sun and moon world clocks on Calendar.
- Full-area scroll and swipe page flipping.

### Daemon and providers

- Lyrics from four sources: `unison`, `lrcred`, `lrclib`, and `kugou`, including TTML.
- Grok usage provider support.
- GSConnect MPRIS media separation in `isled`.

## Intentionally removed from upstream

- Isle's top-bar items and menus. GNOME's native top bar stays.
- Isle's dock.
- Overview background blur.
- Deprecated glass keys.

## Building & installing this fork

Build `isled` from this branch. Upstream's release binary does not include the four-source lyrics or GSConnect media separation:

```sh
git clone -b personal https://github.com/caffeinepx/isle.git
cd isle
cargo build --release --locked -p isle-daemon
```

For the standard Isle setup, installer, and settings, follow [upstream](https://github.com/zickrian/isle) and its [installation guide](https://github.com/zickrian/isle/blob/main/docs/install.md). Do not use upstream's one-line installer or release packages if you want this fork's daemon.

## License

GPL-3.0-or-later, same as upstream. See [LICENSE](LICENSE).

Isle includes or takes from:

- [Inter](https://rsms.me/inter/) (`data/fonts`), under the [SIL Open Font License 1.1](data/fonts/Inter-LICENSE.txt).
- [Hairline Icons](https://hairlineui.com/icons) by Hairline UI, MIT ([notice](gnome-extension/NOTICE-hairline-icons.txt)).
- Glass-edge lighting on Windows from [rust-glass](https://github.com/MasterKPG/rust-glass), MIT, Copyright © 2026 Mohammad Amara.
- Calendar and sparkle shapes from [Lucide](https://lucide.dev), ISC ([notice](gnome-extension/NOTICE-lucide.txt)).
- Assistant expressions from [bloub](https://github.com/jeremy-prt/bloub) by Jérémy Perret, MIT ([notice](gnome-extension/NOTICE-bloub.txt)), and object shapes from [open-bot-avatar](https://github.com/DominikScholz/open-bot-avatar) by Dominik Scholz, MIT ([notice](gnome-extension/NOTICE-open-bot-avatar.txt)).
- Claude, OpenAI, OpenCode and Qwen logos from [Simple Icons](https://simpleicons.org) (CC0).
- The island's liquid glass from [Liquid Glass](https://github.com/ryohsuke1231/liquid-glass), MIT ([notice](gnome-extension/NOTICE-liquid-glass.txt)). Weather scenes from Sanket, GPL-3 ([notice](gnome-extension/NOTICE-sanket.txt)).

Lyrics come from [Unison](https://betterlyrics.org), [lrc.red](https://lrc.red), [LRCLIB](https://lrclib.net) and [KuGou](https://www.kugou.com).
