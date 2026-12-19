---
name: verify-better-clips
description: Verifies Better Clips in real OBS and Chromium with local Google, YouTube, D1 and R2 fixtures. Use for replay capture, pairing, YouTube uploads and imports, FilmCraft, private edit saves and release checks.
---

# Verify Better Clips

Use a disposable Ubuntu x86-64 orb with display `:97` and ports 8787, 9229, 9393 and 9394 free. Start with no OBS process, `web/.dev.vars`, `web/.wrangler/state` or `.amp/in/artifacts/filmcraft`. Keep all fixtures on loopback without a portal. Never export pairing URLs, keyring data, Worker logs or OBS configs.

```bash
set -e
.agents/setup
sudo -n apt-get update -qq
sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
  obs-studio qt6-svg-plugins xvfb xdotool openbox xclip x11-utils x11-xserver-utils libgl1-mesa-dri sqlite3 \
  python3-pyatspi at-spi2-core dbus-x11 gnome-keyring libsecret-tools ffmpeg imagemagick iptables jq
S=$PWD/.agents/skills/verify-better-clips/scripts
id=$(date +%s | tail -c 9)
E=$PWD/.amp/in/artifacts/bc-$id
uv venv --python 3.12 .amp/in/lab-venv
source .amp/in/lab-venv/bin/activate
uv pip install playwright==1.66.1 'yt-dlp[default]==2026.12.12'
# Use Chrome or Chromium with H.264 and AAC support.
command -v chromium || ln -s "$(command -v google-chrome)" "$VIRTUAL_ENV/bin/chromium"
trap '"$S/lab" stop "$id"' EXIT
"$S/lab" start "$id"
"$S/lab" protocol "$id"
"$S/drive" "$id"
"$S/lab" gates "$id"
```

`protocol` uses the real C++ upload transport, a local identity provider and disposable storage. It tests playback, FilmCraft and Quick edit exports, recovery after a lost upload response, account isolation and a local yt-dlp fixture. The TLS probe expects `Qt supports TLS: 0` and `plugin HTTPS: HTTP 401` using a loopback certificate trusted only in its mount namespace. The interactive identity fixture starts after the browser suite releases port 9393.

`drive` builds and installs the plugin in an isolated OBS profile. It pairs, restarts a failed buffer, saves a calibration replay, compares the YouTube fixture’s upload with the local MP4, opens that upload through the importer and checks pairing across restart. Inspect `$E` for readable hints and controls. For failures use `DISPLAY=:97 "$S/obs-ui"`, `agent-browser --session "yt-$id" snapshot -i` and the private `/dev/shm/better-clips-$UID-$id/protocol.log` before stopping the lab. For timing changes also capture with a one-second recording keyframe interval. Check that the first packet is a keyframe and duration exceeds the chosen window by at most one keyframe interval.

`gates` checks formatting and the web build. This lab does not exercise native Windows or macOS packages, live OAuth, live YouTube downloads or posting.
