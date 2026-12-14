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

# Material 图标字体不能被裁。
#
# `--tree-shake-icons` 只扫我们自己代码里出现的码点，框架内部用的图标（Chip 的
# 删除按钮是 Icons.cancel）不在扫描范围——栽完之后那些图标全部变成“?”方框，
# 而代码里看着一切正常。所以构建一律带 --no-tree-shake-icons，字体应该接近
# 1.6MB；几 KB 就是又裁过了。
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

