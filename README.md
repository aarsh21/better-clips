<div align="center">

# Better Clips

**Save the last 30 seconds of a game with one shortcut.**

The Better Clips plugin for OBS keeps a local MP4 and uploads the replay to your YouTube channel as **unlisted**. Anyone with the link can watch. Google may restrict uploads to private.

[![Latest release](https://img.shields.io/github/v/release/aarsh21/better-clips?label=release&color=f0a640)](https://github.com/aarsh21/better-clips/releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/aarsh21/better-clips/push.yaml?branch=main&label=plugin%20build)](https://github.com/aarsh21/better-clips/actions/workflows/push.yaml)
[![Web app](https://img.shields.io/github/actions/workflow/status/aarsh21/better-clips/web.yaml?branch=main&label=web%20app)](https://github.com/aarsh21/better-clips/actions/workflows/web.yaml)
[![OBS 31–33](https://img.shields.io/badge/OBS-31%20%E2%80%93%2033-302e31?logo=obsstudio)](https://obsproject.com)
[![License: GPL-2.0](https://img.shields.io/github/license/aarsh21/better-clips?color=blue)](LICENSE)

[Install](#install) · [Try the editor](https://clips.zabimaru.me/apps/?edit=new) · [How it works](#how-it-works) · [The web app](web/README.md) · [FAQ](#faq) · [Contributing](CONTRIBUTING.md)

</div>

## Features

- **Capture a replay.** OBS reuses encoded frames and keeps the MP4 in your recording folder, even if the upload fails.
- **Open [your dashboard](https://clips.zabimaru.me/apps/).** Find links to uploads reported by OBS alongside your private edits. Better Clips doesn’t sync your channel. Manage your YouTube videos in [YouTube Studio](https://studio.youtube.com/).
- **Try an edit without signing in.** [Open the editor](https://clips.zabimaru.me/apps/?edit=new), then choose **Try the sample video** or pick your own MP4 up to 512 MiB. Trim, crop to 9:16, adjust volume or add text in **Quick edit**, or open the full **FilmCraft** timeline.
- **Export an MP4.** After rendering an edit, choose **Save to device and library** to download it and save a private copy together. Only rendered edits use private storage: **512 MiB per file**, **5 GiB per account**. Guests can use **Save MP4** to download only. Edits never post automatically. To publish one, upload the saved MP4 yourself in YouTube Studio.

## Install

**1. Install the plugin.** This pairing and upload flow requires [version 0.7.0](https://github.com/aarsh21/better-clips/releases/tag/0.7.0) or newer. Close OBS and run the command for your computer:

```sh
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/aarsh21/better-clips/main/install.sh | sh
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/aarsh21/better-clips/main/install.ps1 | iex
```

The script waits for OBS to close and checks the new plugin before replacing
the installed copy. On upgrade it keeps the previous Better Clips version in
`plugin-backups`, beside OBS’s `plugins` directory. You can also install a package from the [latest release](https://github.com/aarsh21/better-clips/releases/latest).

**2. Pair OBS.** In **Tools → Better Clips Settings**, click **Sign in with Google**. In your browser, choose the account for your YouTube channel and allow Better Clips to upload videos from this device. Pair each computer again after upgrading from an older plugin.

Back in OBS, answer **Made for kids?** accurately and check **Audio track**. Turn on **Review each clip before uploading** if you want to choose between **Upload unlisted** and **Keep local copy only** for each replay. Otherwise the Better Clips shortcut uploads automatically. Click **Save**.

**3. Save a replay.** Check that your game appears in the OBS preview. In **Settings → Output**, enable **Replay Buffer** and set it to 30 seconds. Click **OK**, then **Start Replay Buffer**. Play for 30 seconds and press **Ctrl+Alt+R**, or use the button in the Better Clips dock. Change the shortcut in **Settings → Hotkeys**.

**4. Check both copies.** Choose **File → Show Recordings** in OBS to find your MP4. Once uploaded, find the link on [your dashboard](https://clips.zabimaru.me/apps/) using the same Google account. Check visibility in YouTube Studio before sharing. Keep your own copies of important clips. Uploads and storage aren’t guaranteed.

### Requirements

|                | Supported                                                                                 |
| -------------- | ----------------------------------------------------------------------------------------- |
| OBS            | 31, 32 and 33                                                                             |
| Windows        | 10 and 11, x64                                                                            |
| macOS          | 12 or newer, Apple Silicon and Intel                                                      |
| Linux          | x86_64, OBS from your distro or the OBS PPA (Flatpak OBS isn't supported yet)             |
| Video encoders | Anything that outputs H.264, HEVC or AV1: x264, NVENC, AMF, Quick Sync, Apple VT, SVT-AV1 |
| Audio encoders | AAC or Opus                                                                               |

## How it works

OBS buffers encoded packets in memory. When you save a replay, the plugin writes a local MP4 and sends it in chunks to the Better Clips Worker using a device token. The Worker forwards the chunks to YouTube. Cloudflare D1 holds account records, upload metadata and an encrypted Google refresh token for each paired device. OBS doesn’t get the Google token. No original MP4 is stored in R2.

For [self-hosting](web/README.md), configure D1 (`DB`), private R2 (`EDITS`, for rendered edits only) and Google web OAuth. Register your exact origin followed by `/api/youtube/callback`. Web sign-in at `/api/library/connect?purpose=login` requests `openid email` only. OBS pairing additionally requires `youtube.upload` and offline access. Enable the YouTube Data API for OBS uploads only. Neither the dashboard nor the editor uses it to read your channel or publish edits.

## FAQ

<details>
<summary><b>What happens if my internet drops while saving?</b></summary>

Your local MP4 stays in the recording folder. Check the Better Clips dock for progress. If you’re unsure whether the upload finished, look in YouTube Studio before retrying to avoid uploading the same video twice.

</details>

<details>
<summary><b>Where are my old YouTube uploads?</b></summary>

Older YouTube entries are archived links, not stored copies. Removing a link from the dashboard won’t change the original video. Changes in [YouTube Studio](https://studio.youtube.com/) won’t update the dashboard either.

</details>

<details>
<summary><b>How do I stop uploads?</b></summary>

Choose **Tools → Better Clips Settings → Unpair this OBS** or remove the paired device in the web app under **Settings → Account**. This removes its stored refresh token without deleting videos, local MP4s or saved edits. Signing out of the web app alone doesn’t stop OBS. To revoke access across devices, remove Better Clips in your [Google Account](https://myaccount.google.com/permissions).

</details>

<details>
<summary><b>Can I edit my own YouTube upload?</b></summary>

For an eligible OBS upload, choose **Edit in FilmCraft** on the dashboard. If the operator has enabled the optional yt-dlp importer, it tries to load your authorized public or unlisted replay without requesting folder access or a description code. Use only videos you have permission to download and edit that aren’t made for kids.

For other YouTube links, sign in and confirm your permission and the audience. Paste the verification code on its own line in the video description in YouTube Studio. Save it and return to verify. This proves control, not permission. The importer doesn’t use sign-in cookies or access private videos. Even eligible videos may be unavailable. If import fails, select your local MP4 instead.

</details>

<details>
<summary><b>Does it slow down my game or stream?</b></summary>

No extra encoding happens: the plugin reuses OBS's encoded frames. Packaging
and uploading run on a background thread. The clip is briefly held twice in
memory while it's packaged (about 90 MB for a minute at 12 Mbps), then the
buffered frames are freed.

</details>

<details>
<summary><b>Does OBS's own Save Replay still work?</b></summary>

Yes. OBS's **Save Replay** button and hotkey still save a file as usual. The
plugin adds its own button and hotkey next to them.

</details>

<details>
<summary><b>The hotkey only works while OBS is focused (Hyprland and other Wayland desktops)</b></summary>

Wayland only sends key presses to the focused window, and OBS has no global
hotkey support there yet
([obs-studio#10538](https://github.com/obsproject/obs-studio/issues/10538)).
On Hyprland, keep your key bound to **Save Replay to YouTube (Unlisted)** in OBS
(Ctrl + Alt + R below) and let Hyprland pass it to OBS:

```lua
-- Hyprland 0.55 or newer (Lua config)
hl.bind("CTRL + ALT + R", hl.dsp.pass({ window = [[class:com\.obsproject\.Studio]] }))
```

```ini
# Older Hyprland (hyprland.conf)
bind = CTRL ALT, R, pass, class:^(com\.obsproject\.Studio)$
```

If nothing happens, check OBS's window class with `hyprctl clients`.

Alternatively, install
[obs-wayland-hotkeys](https://github.com/leia-uwu/obs-wayland-hotkeys) (AUR:
`obs-wayland-hotkeys-git`), which registers OBS's hotkeys with the
GlobalShortcuts portal. It needs `xdg-desktop-portal-hyprland`. Assign a key in
the dialog it shows when OBS starts, find the shortcut's name with
`hyprctl globalshortcuts`, and bind it with Hyprland's `global` dispatcher. See
the [Hyprland wiki](https://wiki.hypr.land/configuring/core/binds/globals/).

</details>

<details>
<summary><b>Which format makes the smallest clips?</b></summary>

The plugin doesn't re-encode, so size depends only on your OBS encoder
settings; the MP4 container adds about 0.03%. AV1 gives the smallest files for
the same quality, and a quality-based rate control (CQP or QVBR) saves more than
CBR on quiet scenes. Note that older iPhones and Macs can't play AV1.

</details>

## Building

The plugin is based on
[obs-plugintemplate](https://github.com/obsproject/obs-plugintemplate) and needs
libobs, obs-frontend-api, Qt 6 and libcurl.

```sh
# Debian / Ubuntu
sudo apt install obs-studio libobs-dev qt6-base-dev libcurl4-openssl-dev libsecret-1-dev cmake ninja-build pkg-config
cmake --preset ubuntu-x86_64
cmake --build build_x86_64
```

For Windows and macOS, use the `windows-x64` and `macos` presets, or push to a
fork and let GitHub Actions build all three. The web app lives in [`web/`](web)
and builds with `pnpm install && pnpm build`.

## Contributing

Bug reports, ideas and pull requests are welcome. Read
[CONTRIBUTING.md](CONTRIBUTING.md) for how the project is laid out and what the
checks expect, and [SECURITY.md](SECURITY.md) to report a vulnerability
privately.

## License

[GPL-2.0](LICENSE), like OBS itself. Not affiliated with OBS Project or
Cloudflare.
