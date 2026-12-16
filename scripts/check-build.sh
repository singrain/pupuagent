#!/bin/bash
# Build self-check: Dart output inside the app must be newer than lib/ sources.
#
# Why: flutter build sometimes only relinks the native part and exits 0 with Built,
# while the Dart layer stays at the last build — old UI after a rebuild and restart.
#
# Check the copy inside the app bundle, not Build/Products/Release/App.framework
# (an intermediate that drifts).
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/build/macos/Build/Products/Release/pupu.app/Contents/Frameworks/App.framework/Versions/A/App"
if [ ! -f "$APP" ]; then
  echo "❌ 找不到包内的 Dart 产物：$APP"
  exit 1
fi
NEWER=$(find "$ROOT/lib" -name "*.dart" -newer "$APP" 2>/dev/null | head -3)
if [ -n "$NEWER" ]; then
  echo "❌ Dart 产物比源码旧，这次构建没编进去："
  printf '   %s\n' $NEWER
  echo "   办法：rm -rf build/macos/Build/Products/Release/App.framework build/macos/Build/Products/Release/pupu.app/Contents/Frameworks/App.framework 后重建"
  exit 1
fi
echo "✓ Dart 产物是最新的（$(date -r "$APP" '+%H:%M')）"

# The Material icon font must not be tree-shaken.
#
# --tree-shake-icons only scans code points in our code; framework icons (Chip's
# delete button is Icons.cancel) get cut into ? boxes. Always build with
# --no-tree-shake-icons; the font should be near 1.6MB.
FONT="$ROOT/build/macos/Build/Products/Release/pupu.app/Contents/Frameworks/App.framework/Versions/A/Resources/flutter_assets/fonts/MaterialIcons-Regular.otf"
if [ -f "$FONT" ]; then
  SIZE=$(stat -f%z "$FONT")
  if [ "$SIZE" -lt 500000 ]; then
    echo "❌ MaterialIcons 字体只有 $SIZE 字节，图标被裁了，界面上会看到 ? 方框"
    echo "   办法：构建时加 --no-tree-shake-icons"
    exit 1
  fi
  echo "✓ 图标字体完整（$((SIZE / 1024)) KB）"
fi

