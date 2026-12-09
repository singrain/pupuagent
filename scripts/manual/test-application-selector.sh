#!/bin/bash
# Execute the production resolver against isolated app identities, never query UI.
set -euo pipefail
source "$(dirname "$0")/../dev-env.sh"
fixture="$PUPU_ROOT/.dev/tmp/application-selector-test.swift"
printf 'import Foundation\n' > "$fixture"
sed -n '/^\/\/ BEGIN_APPLICATION_SELECTOR$/,/^\/\/ END_APPLICATION_SELECTOR$/p' "$PUPU_ROOT/macos/Runner/MainFlutterWindow.swift" >> "$fixture"
cat >> "$fixture" <<'SWIFT'
typealias App = PupuApplicationSelector.Candidate
let apps = [App(pid: 42, bundleId: "example.browser", names: ["浏览器", "Browser", "BrowserExecutable"]), App(pid: 43, bundleId: "example.editor", names: ["エディタ", "Editor", "EditorExecutable"])]
for name in ["浏览器", "Browser", "browser", " Browser ", "BrowserExecutable", "example.browser"] { assert(try! PupuApplicationSelector.resolve(name, candidates: apps) == 42) }
for name in ["エディタ", "Editor", "EditorExecutable", "example.editor"] { assert(try! PupuApplicationSelector.resolve(name, candidates: apps) == 43) }
// Regression from c5fcfef: localized-only matching rejects a canonical name.
let oldMatch = apps[0].bundleId == "Browser" || apps[0].names[0].caseInsensitiveCompare("Browser") == .orderedSame
assert(!oldMatch)
assert(try! PupuApplicationSelector.resolve("Browser", candidates: apps) == 42)
func rejected(_ name: String, _ candidates: [App], ambiguous: Bool) {
  do { _ = try PupuApplicationSelector.resolve(name, candidates: candidates); fatalError("Expected refusal") }
  catch PupuApplicationSelector.Failure.ambiguous { assert(ambiguous) }
  catch PupuApplicationSelector.Failure.notFound { assert(!ambiguous) }
  catch { fatalError("Unexpected error") }
}
rejected("Brows", apps, ambiguous: false)
rejected("", apps, ambiguous: false)
rejected("Missing", apps, ambiguous: false)
rejected("Browser", apps + [App(pid: 44, bundleId: "example.other", names: ["Browser"])], ambiguous: true)
// An exact stable identifier wins over a misleading display name.
assert(try! PupuApplicationSelector.resolve("example.browser", candidates: apps + [App(pid: 44, bundleId: "example.other", names: ["example.browser"])]) == 42)
rejected("example.browser", apps + [App(pid: 44, bundleId: "example.browser", names: ["Other"])], ambiguous: true)
assert(try! PupuApplicationSelector.resolve("Browser", candidates: apps + [apps[0]]) == 42)
print("Application selector: regression, localization, identity and ambiguity passed")
SWIFT
swift -module-cache-path "$SWIFT_MODULE_CACHE_PATH" "$fixture"
