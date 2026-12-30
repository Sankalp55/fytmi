#!/bin/zsh -l
# Double-click to start Fytmi and open it in your browser. Close this window to stop it.
cd "${0:A:h}" || exit 1
PORT="${PORT:-4545}"
URL="http://localhost:$PORT"

# Node is often installed with a version manager that only some shells know about, and an old one may come first.
ok() { "$1" -e 'require("node:sqlite")' 2>/dev/null; } # what the log is kept with
if ! ok node; then
  for d in "$HOME"/.nvm/versions/node/*/bin(NOn) /opt/homebrew/bin /usr/local/bin "$HOME/.volta/bin"; do
    ok "$d/node" && { path=("$d" $path); break; }
  done
fi
if ! ok node; then
  echo "Fytmi needs Node.js 22.13 or newer. Install it from https://nodejs.org, then double-click this again."
  read -k1 "?Press any key to close."
  exit 1
fi

if curl -s "$URL/api/welcome" | grep -q '"app":"fytmi"'; then
  open "$URL"
  exit 0
fi
if curl -s "$URL/api/state" | grep -q '"dataFolder"'; then
  echo "An older Fytmi is still running. Close its window, then double-click this again."
  read -k1 "?Press any key to close."
  exit 1
fi
( for i in {1..50}; do sleep 0.2; curl -s "$URL/api/welcome" | grep -q '"app":"fytmi"' && { open "$URL"; break; }; done ) &
export PORT
exec node --disable-warning=ExperimentalWarning server.mjs
