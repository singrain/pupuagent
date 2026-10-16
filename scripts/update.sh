#!/bin/bash
set -euo pipefail
PUPU_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PUPU_APP="$PUPU_ROOT/build/macos/Build/Products/Release/pupu.app"
# Run only after Pupu has finished its current task and any draft is saved.
"$PUPU_ROOT/scripts/build.sh"
/usr/bin/codesign --verify --deep --strict "$PUPU_APP"
# Match this checkout's executable, not every process with the same name.
/bin/ps -ax -o pid= -o comm= | while read -r pupu_pid pupu_executable; do
  if [[ "$pupu_executable" == "$PUPU_APP/Contents/MacOS/pupu" ]]; then
    kill -TERM "$pupu_pid"
    for ((attempt = 0; attempt < 50; attempt++)); do
      if ! kill -0 "$pupu_pid" 2>/dev/null; then break; fi
      /bin/sleep 0.2
    done
    if kill -0 "$pupu_pid" 2>/dev/null; then
      echo 'Pupu 尚未退出；请正常退出后运行 scripts/run.sh。' >&2
      exit 1
    fi
  fi
done
"$PUPU_ROOT/scripts/run.sh"
