#!/bin/bash
# Source this file so all configurable development output stays on the SSD.
PUPU_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PUB_HOSTED_URL="https://pub.flutter-io.cn"
export PUB_CACHE="$PUPU_ROOT/.dev/pub-cache"
export TMPDIR="$PUPU_ROOT/.dev/tmp/"
export XDG_CACHE_HOME="$PUPU_ROOT/.dev/cache"
export npm_config_cache="$PUPU_ROOT/.dev/cache/npm"
export XDG_CONFIG_HOME="$PUPU_ROOT/.dev/config"
export CFFIXED_USER_HOME="$PUPU_ROOT/.dev/home"
export CP_HOME_DIR="$PUPU_ROOT/.dev/cocoapods"
export COCOAPODS_DISABLE_STATS=true
export CLANG_MODULE_CACHE_PATH="$PUPU_ROOT/.dev/cache/clang"
export SWIFT_MODULE_CACHE_PATH="$PUPU_ROOT/.dev/cache/swift"
export SWIFTPM_MODULECACHE_OVERRIDE="$PUPU_ROOT/.dev/cache/swiftpm"
export LLVM_CACHE_DIR="$PUPU_ROOT/.dev/cache/llvm"
export FLUTTER_SUPPRESS_ANALYTICS=true
export DART_SUPPRESS_ANALYTICS=true
export PYTHONDONTWRITEBYTECODE=1
export PYTHONPYCACHEPREFIX="$PUPU_ROOT/.dev/cache/python"
export PATH="$PUPU_ROOT/.dev/flutter/bin:$PATH"
mkdir -p "$PUB_CACHE" "$TMPDIR" "$XDG_CACHE_HOME" "$XDG_CONFIG_HOME" "$CFFIXED_USER_HOME" "$CP_HOME_DIR" "$CLANG_MODULE_CACHE_PATH" "$SWIFT_MODULE_CACHE_PATH" "$SWIFTPM_MODULECACHE_OVERRIDE" "$LLVM_CACHE_DIR"
