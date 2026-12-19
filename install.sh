#!/bin/sh
# Installs Better Clips for OBS on macOS or Linux.
set -eu

REPO="aarsh21/better-clips"

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
fail() {
	printf '\033[31mError:\033[0m %s\n' "$*" >&2
	exit 1
}


command -v curl >/dev/null || fail "curl is required."
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

case "$(uname -s)" in
Darwin)
	OS=macos
	OBS_CONFIG="$HOME/Library/Application Support/obs-studio"
	OBS_PROCESS=OBS
	;;
Linux)
	OS=linux
	OBS_CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/obs-studio"
	OBS_PROCESS=obs
	if ! command -v obs >/dev/null && command -v flatpak >/dev/null &&
		flatpak info com.obsproject.Studio >/dev/null 2>&1; then
		fail "The Flatpak version of OBS isn't supported yet. Install OBS from your distribution or the OBS PPA."
	fi
	[ "$(uname -m)" = x86_64 ] || fail "Only x86_64 Linux is supported."
	;;
*) fail "Use install.ps1 on Windows." ;;
esac

# The plugin replaces files OBS has open, so OBS must be closed.
if pgrep -x "$OBS_PROCESS" >/dev/null 2>&1; then
	say "Close OBS to continue. Waiting for it to quit..."
	while pgrep -x "$OBS_PROCESS" >/dev/null 2>&1; do sleep 1; done
fi

# OBS_R2_PACKAGE installs a local package instead, for testing.
if [ -n "${OBS_R2_PACKAGE:-}" ]; then
	# The ar/bsdtar fallbacks change directory before unpacking.
	case "$OBS_R2_PACKAGE" in
	/*) PACKAGE="$OBS_R2_PACKAGE" ;;
	*) PACKAGE="$PWD/$OBS_R2_PACKAGE" ;;
	esac
else
	TAG=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest")
	VERSION=${TAG##*/}
	case "$VERSION" in
	0.[0-6].*) fail "YouTube uploads through Better Clips need version 0.7.0 or newer. No compatible release is available yet." ;;
	esac
	case "$OS" in
	macos) ASSET="better-clips-$VERSION-macos-universal.pkg" ;;
	linux) ASSET="better-clips-$VERSION-x86_64-linux-gnu.deb" ;;
	esac
	say "Downloading Better Clips $VERSION..."
	PACKAGE="$TMP/$ASSET"
	curl -fsSL -o "$PACKAGE" "https://github.com/$REPO/releases/download/$VERSION/$ASSET" ||
		fail "Could not download $ASSET."
fi

if [ "$OS" = macos ]; then
	# The package installs into ~/Library, so it needs no password.
	say "Installing the plugin..."
	installer -pkg "$PACKAGE" -target CurrentUserHomeDirectory >/dev/null ||
		fail "The installer failed."
	PLUGIN="$OBS_CONFIG/plugins/better-clips.plugin"
	[ -d "$PLUGIN" ] || fail "The plugin wasn't installed to $PLUGIN."
else
	# OBS loads plugins from ~/.config/obs-studio/plugins too, so unpack the
	# .deb there instead of installing it system-wide.
	say "Installing the plugin..."
	mkdir -p "$TMP/deb"
	if command -v dpkg-deb >/dev/null; then
		dpkg-deb -x "$PACKAGE" "$TMP/deb"
	elif command -v ar >/dev/null; then
		(cd "$TMP/deb" && ar x "$PACKAGE" && tar -xf data.tar.*)
	elif command -v bsdtar >/dev/null; then
		(cd "$TMP/deb" && bsdtar -xf "$PACKAGE" && tar -xf data.tar.*)
	else
		fail "Need dpkg-deb, ar or bsdtar to unpack the plugin."
	fi
	SO=$(find "$TMP/deb" -path '*/obs-plugins/better-clips.so' | head -n 1)
	LOCALE=$(find "$TMP/deb" -path '*/obs-plugins/better-clips/locale' -type d | head -n 1)
	[ -n "$SO" ] || fail "The package has no plugin in it."

	PLUGIN="$OBS_CONFIG/plugins/better-clips"
	# Stage and keep the previous version outside OBS's module search path.
	mkdir -p "$OBS_CONFIG/plugins" "$OBS_CONFIG/plugin-backups"
	STAGE=$(mktemp -d "$OBS_CONFIG/plugin-backups/staged.XXXXXX")
	trap 'rm -rf "$TMP" "$STAGE"' EXIT
	mkdir -p "$STAGE/bin/64bit" "$STAGE/data"
	cp "$SO" "$STAGE/bin/64bit/better-clips.so"
	[ -n "$LOCALE" ] && [ -s "$LOCALE/en-US.ini" ] || fail 'The package is missing its locale.'
	cp -R "$LOCALE" "$STAGE/data/locale"
	# Older OBS versions can have the right library names but lack required functions.
	DEPS=$(LC_ALL=C ldd -r "$STAGE/bin/64bit/better-clips.so" 2>&1) || fail 'Cannot load the staged Linux plugin.'
	case "$DEPS" in
	*'not found'*|*'undefined symbol:'*)
		fail "Missing or incompatible plugin libraries (requires OBS 31 or newer):
$(printf '%s\n' "$DEPS" | grep -E 'not found|undefined symbol:' | head -n 5)" ;;
	esac
	nm -D --defined-only "$STAGE/bin/64bit/better-clips.so" | grep -q ' obs_module_load$' || fail 'The package does not contain a loadable OBS module (requires nm).'
	BACKUP="$OBS_CONFIG/plugin-backups/better-clips"
	if [ -e "$PLUGIN" ]; then
		rm -rf "$BACKUP"
		mv "$PLUGIN" "$BACKUP"
	fi
	if ! mv "$STAGE" "$PLUGIN"; then
		[ ! -d "$BACKUP" ] || mv "$BACKUP" "$PLUGIN"
		fail 'Could not install the staged plugin.'
	fi
	rm -rf "$OBS_CONFIG/plugins/obs-replay-r2"
	as_root() {
		if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi
	}
	if [ "$(dpkg-query -W -f='${db:Status-Status}' obs-replay-r2 2>/dev/null || :)" = installed ]; then
		say "Removing the old system-wide plugin..."
		as_root dpkg --remove obs-replay-r2
	fi
	for prefix in /usr /usr/local; do
		for old in "$prefix"/lib/*/obs-plugins/obs-replay-r2.so "$prefix/lib/obs-plugins/obs-replay-r2.so" \
			"$prefix/share/obs/obs-plugins/obs-replay-r2"; do
			[ ! -e "$old" ] || as_root rm -rf -- "$old"
		done
	done
fi


say "Installed to $PLUGIN"
say "In OBS, open Tools > Better Clips Settings, sign in with Google, check the audience and click Save."
say "Replays are saved locally and uploaded to YouTube as unlisted. Anyone with the link can watch."

# Open OBS, if this is a desktop session.
if [ "$OS" = macos ]; then
	open -a OBS 2>/dev/null || say "Open OBS to finish."
elif [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v obs >/dev/null; then
	(nohup obs >/dev/null 2>&1 &)
else
	say "Open OBS to finish."
fi
