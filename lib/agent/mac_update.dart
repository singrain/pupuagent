import 'dart:io';

/// The executable itself must never be used as a bundle replacement target.
String? macBundlePath(String executable) {
  const suffix = '/Contents/MacOS/pupu';
  if (!executable.startsWith('/') || !executable.endsWith('.app$suffix')) {
    return null;
  }
  return executable.substring(0, executable.length - suffix.length);
}

Future<void> stageMacUpdate(File dmg, String app) async {
  if (!Platform.isMacOS ||
      macBundlePath(Platform.resolvedExecutable) != app ||
      await FileSystemEntity.type(app, followLinks: false) !=
          FileSystemEntityType.directory) {
    throw const FileSystemException('Invalid application location');
  }
  // Stage beside the installation so both renames stay on the same volume.
  final work = await Directory(app).parent.createTemp('.pupu-update-');
  try {
    final prepare = await Process.run('/bin/sh', [
      '-c',
      prepareMacUpdate,
      'prepare',
      work.path,
      dmg.absolute.path,
      app,
    ]);
    if (prepare.exitCode != 0) {
      throw ProcessException(
        'prepare',
        const [],
        'Update validation failed',
        prepare.exitCode,
      );
    }
    await Process.start('/bin/sh', [
      '-c',
      swapMacUpdate,
      'swap',
      work.path,
      app,
      '$pid',
    ], mode: ProcessStartMode.detached);
  } catch (_) {
    // The image mounts outside the staging tree. Never recurse into a mounted DMG.
    await work.delete(recursive: true);
    rethrow;
  }
}

const prepareMacUpdate = r'''
set -eu
work=$1
image=$2
app=$3
mnt=$(mktemp -d "${TMPDIR:-/tmp}/pupu-image.XXXXXXXX")
trap 'rmdir "$mnt" 2>/dev/null || true' EXIT
/usr/bin/hdiutil attach "$image" -readonly -nobrowse -quiet -mountpoint "$mnt"
trap '/usr/bin/hdiutil detach "$mnt" -quiet && rmdir "$mnt" || true' EXIT
source="$mnt/Pupu.app"
[ -d "$source" ] || source="$mnt/pupu.app"
[ -d "$source" ] && [ ! -L "$source" ] || exit 3
next="$work/next.app"
/usr/bin/ditto "$source" "$next"
[ -x "$next/Contents/MacOS/pupu" ]
[ -x "$next/Contents/Resources/pupu-runtime/node" ]
[ -f "$next/Contents/Resources/pupu-harness/server.mjs" ]
for bundle in "$app" "$next"; do
  [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$bundle/Contents/Info.plist")" = com.personalagent.pupu ]
done
/usr/bin/codesign --verify --deep --strict "$next"
''';

// Only the child launched here may be stopped on a failed readiness check.
// The previous bundle remains recoverable even if restoring its name fails.
const swapMacUpdate = r'''
set -eu
work=$1
app=$2
owner=$3
previous="$work/previous.app"
next="$work/next.app"
child=''
rollback() {
  trap - EXIT HUP INT TERM
  if [ -n "$child" ] && kill -0 "$child" 2>/dev/null; then
    kill -TERM "$child" 2>/dev/null || true
    sleep 1
    if kill -0 "$child" 2>/dev/null; then kill -KILL "$child" 2>/dev/null || true; fi
    wait "$child" 2>/dev/null || true
  fi
  if [ -d "$previous" ]; then
    if [ -d "$app" ]; then /bin/mv "$app" "$work/failed.app"; fi
    /bin/mv "$previous" "$app"
  fi
  /usr/bin/open "$app"
}
i=0
while kill -0 "$owner" 2>/dev/null; do
  i=$((i+1))
  [ "$i" -lt 150 ] || exit 2
  sleep 0.2
done
[ -d "$app" ] && [ -d "$next" ] && [ ! -e "$previous" ] || exit 3
trap rollback EXIT HUP INT TERM
/bin/mv "$app" "$previous"
/bin/mv "$next" "$app"
PUPU_UPDATE_PROBE=1 "$app/Contents/MacOS/pupu" >"$work/start.log" 2>&1 &
child=$!
i=0
while kill -0 "$child" 2>/dev/null; do
  if /usr/bin/grep -qx "PUPU_READY:$child" "$work/start.log"; then
    trap - EXIT HUP INT TERM
    /bin/rm -rf "$previous"
    /bin/rm -f "$work/start.log"
    rmdir "$work"
    exit 0
  fi
  i=$((i+1))
  [ "$i" -lt 300 ] || exit 4
  sleep 0.2
done
exit 5
''';
