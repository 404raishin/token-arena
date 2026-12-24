#!/bin/sh
# Installs or updates the Token Arena command line for this user, without root:
#   curl -fsSL https://raw.githubusercontent.com/404raishin/token-arena/main/install.sh | sh -s -- "<invite or device link>" --name <you>
# With a link it also joins, syncs once and switches automatic sync on.
set -eu

SOURCE=${TOKEN_ARENA_SOURCE:-https://github.com/404raishin/token-arena/archive/refs/heads/main.tar.gz}
APP="$HOME/.local/share/token-arena"
BIN="$HOME/.local/bin/token-arena"

fail() { echo "error: $1" >&2; exit 1; }

main() {
  for tool in node npm curl tar; do
    command -v "$tool" >/dev/null || fail "$tool is needed. Token Arena runs on Node 20 or newer: https://nodejs.org"
  done
  [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ] || fail "Node 20 or newer is needed, this is $(node -v)"
  if [ -e "$BIN" ] || [ -L "$BIN" ]; then
    [ "$(readlink "$BIN")" = "$APP/cli/bin/token-arena.js" ] || fail "$BIN belongs to something else"
  fi

  mkdir -p "$(dirname "$APP")" "$(dirname "$BIN")"
  new=$(mktemp -d "$APP.XXXXXX")
  trap 'rm -rf "$new"' EXIT
  curl -fsSL "$SOURCE" -o "$new/source.tar.gz"
  tar -xzf "$new/source.tar.gz" -C "$new" --strip-components=1
  npm ci --prefix "$new/cli" --omit=dev --no-audit --no-fund --loglevel=error
  chmod +x "$new/cli/bin/token-arena.js"
  # Only the finished copy takes the old one's place.
  mkdir -p "$APP"
  rm -rf "$APP/cli"
  mv "$new/cli" "$APP/cli"
  ln -sf "$APP/cli/bin/token-arena.js" "$BIN"
  echo "Installed $BIN"
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *) echo "Add $HOME/.local/bin to your PATH to type just \`token-arena\`." ;;
  esac

  if [ $# -gt 0 ]; then
    # Running the same command again finishes what a failed first time left out.
    if [ -e "$HOME/.token-arena/config.json" ]; then
      echo "This computer is already in a group, so the link was not used."
    else
      "$BIN" join "$@"
    fi
    "$BIN" sync
    "$BIN" autosync on
  fi
}

# At the end, so that a download cut short runs nothing.
main "$@"
