#!/bin/bash
#
# 构建 macOS 版，一条龙和日常自测都走这里。
#
# 参数集中在这个文件里的原因：`--release` 单独能编过，但漏掉 --no-tree-shake-icons
# 时，框架内部的图标（Chip 的删除按钮是 Icons.cancel）会被裁成「?」方框，代码
# 里看不出任何异常。放在脚本里就不会漏。
#
# 先删包内和中间的 App.framework：flutter build 有时只重链接原生、跳过 Dart 编译，
# 返回 0 却什么都没编进去。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# 构建前先查两边对得上：Dart 在哪个通道调了什么，Swift 有没有在那个通道注册。
# 这类错编译不报，运行时又被 _native 吞掉，只有真点一下才发现——
# 所以放在这里，几十亳秒，每次都跑。
node scripts/check-channels.mjs

rm -rf build/macos/Build/Products/Release/App.framework
rm -rf build/macos/Build/Products/Release/pupu.app/Contents/Frameworks/App.framework

./scripts/flutterw build macos --release --no-pub --no-tree-shake-icons

# Dart 产物时间、图标字体完整性都在这里查。
./scripts/check-build.sh
