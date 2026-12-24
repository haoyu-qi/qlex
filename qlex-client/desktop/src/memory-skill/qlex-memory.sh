#!/bin/sh
# GUI agents often start without shell initialization. Keep the caller's cwd.
set -eu
base=$(CDPATH= cd -P "$(dirname "$0")" && pwd)
for runtime in "${QLEX_NODE:-}" "$(command -v node || true)" /opt/homebrew/bin/node /usr/local/bin/node \
    "$HOME"/.nvm/versions/node/v*/bin/node "$HOME"/.volta/bin/node; do
    [ -x "$runtime" ] || continue
    if "$runtime" -e 'require("node:sqlite")' >/dev/null 2>&1; then
        exec "$runtime" "$base/qlex_memory.mjs" "$@"
    fi
done
printf '%s\n' 'QLEX requires Node.js 22.13+ or 24+ with node:sqlite. Set QLEX_NODE to the absolute node path.' >&2
exit 1
