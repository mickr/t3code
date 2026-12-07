#!/usr/bin/env bash
# Builds the fork's macOS app and installs it over the previous fork build.
#
#   scripts/fork-install.sh [ref] [--open] [--publish]
#
# --publish also attaches the DMG to a GitHub release on the fork, marked latest, for other Macs:
# https://github.com/mickr/t3code/releases/latest. The app is unsigned, so a downloaded copy needs
# `xattr -dr com.apple.quarantine "/Applications/T3 Code.app"` before it opens.
#
# The build runs in its own worktree (it stamps the version into package.json files), from
# `mickr/main` unless a ref is given. A `-fork.` version makes the app "T3 Code" with its own
# app id, data in ~/.t3-fork and auto-update off, so it never touches the stock app.
set -euo pipefail

REF="mickr/main"
OPEN=false
PUBLISH=false
for arg in "$@"; do
  case "$arg" in
    --open) OPEN=true ;;
    --publish) PUBLISH=true ;;
    -*) echo "unknown flag: $arg" >&2; exit 2 ;;
    *) REF="$arg" ;;
  esac
done

REPO="${T3_FORK_REPO:-$HOME/code/t3code}"
WORKTREE="${T3_FORK_BUILD_DIR:-$HOME/code/t3code-build}"
FORK_REPO="mickr/t3code"
APP_ID="local.mickr.t3code.fork"
APP_NAME="T3 Code.app"
INSTALL_DIR="/Applications"
PNPM=(npx -y pnpm@12.14.0)

git -C "$REPO" fetch --quiet mickr
if [ ! -d "$WORKTREE" ]; then
  git -C "$REPO" worktree add --quiet --detach "$WORKTREE" "$REF"
fi
git -C "$WORKTREE" checkout --quiet --force --detach "$REF"
git -C "$WORKTREE" clean --quiet -fd
rm -rf "$WORKTREE/release"

cd "$WORKTREE"
base_version="$(node -p 'require("./apps/desktop/package.json").version')"
version="${base_version%%-*}-fork.$(date +%Y%m%d%H%M)"
echo "Building T3 Code $version from $(git rev-parse --short HEAD) ($REF)"

"${PNPM[@]}" install --frozen-lockfile
T3CODE_DESKTOP_VERSION="$version" "${PNPM[@]}" dist:desktop:dmg:arm64
# The build stamps versions into tracked files; leave the worktree as the ref had it.
git checkout --quiet -- .

dmg="$(ls -t release/*.dmg | head -1)"
mount="$(mktemp -d)"
trap 'hdiutil detach -quiet "$mount" 2>/dev/null || true; rmdir "$mount" 2>/dev/null || true' EXIT
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mount" "$dmg"

if pgrep -f "$INSTALL_DIR/$APP_NAME/Contents/MacOS/" >/dev/null; then
  echo "Quitting the running fork app"
  osascript -e "tell application id \"$APP_ID\" to quit" || true
  for _ in $(seq 1 30); do
    pgrep -f "$INSTALL_DIR/$APP_NAME/Contents/MacOS/" >/dev/null || break
    sleep 1
  done
fi

rm -rf "${INSTALL_DIR:?}/$APP_NAME"
ditto "$mount/$APP_NAME" "$INSTALL_DIR/$APP_NAME"
installed="$(defaults read "$INSTALL_DIR/$APP_NAME/Contents/Info" CFBundleShortVersionString)"
installed_id="$(defaults read "$INSTALL_DIR/$APP_NAME/Contents/Info" CFBundleIdentifier)"
echo "Installed $INSTALL_DIR/$APP_NAME $installed ($installed_id)"
[ "$installed_id" = "$APP_ID" ] || { echo "unexpected bundle id $installed_id" >&2; exit 1; }

if [ "$PUBLISH" = true ]; then
  gh release create "v$version" "$dmg" --repo "$FORK_REPO" --target "$(git rev-parse HEAD)" \
    --latest --title "T3 Code $version" \
    --notes "Fork build of $(git rev-parse --short HEAD) ($REF). Apple Silicon only, unsigned: after copying to /Applications run \`xattr -dr com.apple.quarantine \"/Applications/T3 Code.app\"\`."
fi

if [ "$OPEN" = true ]; then
  open -b "$APP_ID"
fi
