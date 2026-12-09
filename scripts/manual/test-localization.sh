#!/bin/bash
# Exercise production locale resolution and formatting with the shared catalog.
set -euo pipefail
source "$(dirname "$0")/../dev-env.sh"
fixture="$PUPU_ROOT/.dev/tmp/localization-test.swift"
printf 'import Foundation\nimport CryptoKit\nlet fixtureCatalog: URL? = URL(fileURLWithPath: CommandLine.arguments[1])\n' > "$fixture"
sed -n '/^\/\/ BEGIN_PUPU_LOCALIZATION$/,/^\/\/ END_PUPU_LOCALIZATION$/p' "$PUPU_ROOT/macos/Runner/MainFlutterWindow.swift" |
  sed 's@Bundle.main.resourceURL?.appendingPathComponent("pupu-harness/remote/remote-web/localization.json")@fixtureCatalog@' >> "$fixture"
sed -n '/^\/\/ BEGIN_OPERATION_TRUST_SCOPE$/,/^\/\/ END_OPERATION_TRUST_SCOPE$/p' "$PUPU_ROOT/macos/Runner/MainFlutterWindow.swift" >> "$fixture"
cat >> "$fixture" <<'SWIFT'
assert(PupuNative.resolve("zh-HK") == "zh-Hant")
assert(PupuNative.resolve("zh-Hans-HK") == "zh-Hans")
assert(PupuNative.resolve("zh-Hant-CN") == "zh-Hant")
assert(PupuNative.resolve("zh-Hant-TW") == "zh-Hant")
assert(PupuNative.resolve("pt_BR") == "pt")
assert(PupuNative.resolve("fr-FR") == "en")
assert(PupuNative.text("设置", locale: "ja") == "設定")
assert(PupuNative.text("设置", locale: "ko") == "설정")
let literal = "设置 {1} /fixture/中文.swift"
for locale in ["zh-Hans", "zh-Hant", "en", "es", "pt", "ja", "ko"] {
  assert(PupuNative.text("你：{0}", [literal], locale: locale).contains(literal))
  let folders = PupuPersistentGrant.projects(["/fixture/a", "/fixture/b"], locale: locale)
  assert(folders.detail.contains("/fixture/a\n/fixture/b"))
  assert(folders.key == PupuPersistentGrant.projects(["/fixture/a", "/fixture/b"], locale: "en").key)
  let app = PupuPersistentGrant.application(bundle: "fixture.app", path: "/fixture/App.app", provider: "fixture", images: true, locale: locale)
  assert(app.key == app.localized("en").key)
  assert(app.detail.contains("fixture.app"))
  assert(app.detail.contains("/fixture/App.app"))
}
assert(PupuNative.text("始终允许此应用的读取与操作", locale: "es").hasPrefix("Permitir"))
assert(PupuNative.text("允许 Pupu 运行这条命令？", locale: "pt").hasPrefix("Permitir"))
let one: [String: Any] = ["command": "true", "cwd": "/fixture", "_locale": "ja"]
let two: [String: Any] = ["command": "true", "cwd": "/fixture", "_locale": "es"]
assert(PupuOperationTrustScope.key("runCommand", args: one) == PupuOperationTrustScope.key("runCommand", args: two))
print("Native locale formatting and grant identity: passed")
SWIFT
swift -module-cache-path "$SWIFT_MODULE_CACHE_PATH" "$fixture" "$PUPU_ROOT/harness/remote/remote-web/localization.json"
