#!/bin/bash
# 构建自检：qr 包里的 Dart 产物必须比 lib/ 下的源码新。
#
# 为什么要它：`flutter build` 有时只重新链接原生部分，命令返回 0、横幅写着 Built，
# Dart 那层却沿用上次的——于是改了代码、重启、看到的还是旧界面，然后开始怀疑
# 改动本身没生效（我就这么白查过一轮）。
#
# 要注意看的是 app 包里面那份，不是 Build/Products/Release/App.framework：
# 前者是最后装进包里的，后者是中间产物，两者会不同步。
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
