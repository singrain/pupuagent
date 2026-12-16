# macOS notification wake-up and single-instance fix

Task: `single-instance-notification-20261213`. Executor: Codex.
Scope: `Personal Agent-pupu`, `pupu/fixes`, 2026-12-13.

## Conclusions on three issues

### 1. willFinishLaunching is already after the main nib

This project uses `NSMainNibFile=MainMenu`; the nib contains both AppDelegate and MainFlutterWindow.
The original `@main` AppDelegate used AppKit's default entry. The order is:

```
default main -> NSApplicationMain
  -> create NSApplication
  -> load MainMenu nib, deserialise objects and connect outlets
  → MainFlutterWindow.awakeFromNib
      -> FlutterViewController -> engine / plugins / Dart startup
  → NSApplication.run → finishLaunching
      → applicationWillFinishLaunching
      → applicationDidFinishLaunching
```

Apple's NSApplicationMain docs say it loads the main nib before running the app;
finishLaunching docs say run calls it, and willFinish fires at its start.
So FlutterAppDelegate's willFinish isn't uncalled — it just isn't before Flutter.
Native code has already created the engine; whether Dart/Keychain work is done depends on async scheduling; can't rely on that window.

AppDelegate init and willFinish are not the same moment. Per nib lifecycle objects init and outlets connect,
then awakeFromNib; if the custom delegate is created via init it is before the window creates Flutter in
awakeFromNib, so covering init could intercept earlier.
But nib object types may use init or init(coder:), still not a gate before the whole nib load.
Chose an explicit main.swift: take the lock before NSApplicationMain; clear boundary, no nib path dependency.

### 2. ad-hoc does not inherently disable runningApplications

Apple's runningApplications(withBundleIdentifier:) contract is by bundle identifier;
no Developer ID or TeamIdentifier required. TeamIdentifier=not set doesn't mean enumeration fails.
A read-only query returned the fixes app PID 31403, bundle ID com.personalagent.pupu and its full path;
the build still showed Signature=adhoc / TeamIdentifier=not set.

But the list is not an atomic mutex: concurrent launches, not-yet-registered processes, copies/registration all mean
checking-then-starting is wrong. The new scheme decides the primary by flock only; PID queries are best-effort activation,
and window/session recovery is done by the lock holder itself, no bundle ID enumeration or AppleScript.

### 3. Notifications don't necessarily create a new process, but the gate must tolerate it

Can't claim every notification click always creates a process. The system launch event for the bad click wasn't captured,
so it is unconfirmed whether LaunchServices registration, a copy, launch env or another delivery path caused the duplicate.
didReceive also serves notification cold starts, provided the delegate is set in time.

The explicit entry now has two paths:

- Primary: hold the lock, record PID, poll the handoff queue, then call NSApplicationMain as before to load nib/Flutter.
- Secondary: skip NSApplicationMain, create a windowless/dockless native NSApplication and notification delegate,
  run the native event loop to receive a cold-start notification, write sessionId into the primary queue, exit after at most 5s.

The secondary creates no MainFlutterWindow, FlutterViewController, plugins, Dart or harness,
and doesn't enter AppDelegate.applicationWillTerminate to kill the primary's harness.
Keeping a short native process avoids losing the notification response sent to it; exiting in main
would stop the second Flutter but break opening the session from a notification.

## Why the three earlier approaches failed

1. `LSMultipleInstancesProhibited` is a LaunchServices launch restriction, not a kernel lock.
   Apple's docs say it can refuse new instances in the same session but not prevent executing the Mach-O directly.
   open -n being refused only tests that LaunchServices path; it doesn't explain the real click bypassing/mismatching.
   The key stays as auxiliary protection; its failure isn't blamed on ad-hoc without evidence.
2. didFinish checking/exiting is after nib and Flutter init, and check-then-start races.
3. willFinish's flock is also after the nib; old code even passed on open failure and treated all flock errors as already-running.
   Also dev-env.sh sets TMPDIR and CFFIXED_USER_HOME; notification launches may not inherit them,
   so NSTemporaryDirectory may yield two lock paths. Code-based risk, not a reproduced root cause.
   Current old instance lsof shows it locks a file in the system user temp dir; the bad instance's old lock path wasn't captured.

## Implementation details

- Lock and handoff dir are fixed under the login UID's passwd home:
  `~/Library/Application Support/com.personalagent.pupu/Instance`。
  home from getpwuid(getuid()), independent of HOME, TMPDIR, CFFIXED_USER_HOME or app install path.
  Applies to the current non-sandbox config; not claimed as a future Sandbox/App Group design.
- The file lock keeps its FD until exit with O_CLOEXEC / O_NOFOLLOW; the lock file isn't deleted to avoid two inodes/two locks.
  Lock dir/file I/O or non-contended flock errors refuse launch; Flutter is not initialised.
  Crash releases the lock in the kernel; old PID text is not a permanent deadlock.
- sessionId uses an atomic JSON file handoff, primary scans every 250ms and deletes after handling;
  no distributed notification that may be missed during startup. Requests survive primary restarts.
- Old code sent notificationClicked to pupu/data while Dart listened on pupu/desktop — another session-jump bug;
  now all via pupu/desktop. notificationHandlerReady is sent after harness init, only then is a non-empty sessionId delivered,
  so cold start doesn't drop the jump before the Dart handler or history API is ready.
- Only forward the session from a received response, never scan the latest delivered notification to guess the click.

## Verification and boundaries

Automated:

- `bash scripts/manual/test-single-instance.sh`: fixed path independent of env, 12 concurrent contenders,
  PID, notification queue/ready gate, no duplicate consumption, corrupt request, SIGKILL releases lock, old PID, symlink and I/O refusal.
  Final code: PASS.
- `flutter test --no-pub test/notification_handoff_test.dart test/session_search_test.dart`：
  harness ready handshake, desktop channel notification opens the session, existing session search regression.
  Result: 5 tests passed.
- `./scripts/flutterw build macos --release --no-pub`: builds the release app.
  fixes' .dev/flutter pointed into main's SDK; APFS-cloned an isolated SDK under fixes for this build,
  restored the symlink after; no certificate change, no manual codesign or bundle-harness re-sign.
  Xcode's own ad-hoc signing step unchanged. Final build succeeded; `codesign --verify --deep --strict` passed.
  最终代码构建成功；`codesign --verify --deep --strict` 只读校验通过。

Must separate: build/lock tests passing doesn't mean the real notification click path is accepted.
The user's running old process wasn't quit or a notification clicked; an already running process doesn't gain the gate from disk updates.
5 seconds is the secondary's bounded wait for a system response; Apple promises no max delivery time, so on timeout
the session jump isn't guaranteed, but no second Flutter is created. Disk write failures log an error rather than claim success.
Queue deletion means native handed it to Dart, not end-to-end that the user saw the session.

Manual acceptance (user/Pupu):

1. Quit all old versions explicitly, start the new build from fixes' release path, not main's.
2. First run the same `pupu.app/Contents/MacOS/pupu` to test duplicate launch; open -n alone isn't proof.
   Only the primary should log primary MainFlutterWindow.awakeFromNib; the secondary logs native relay and exits ~5s.
3. With the main window hidden/background, trigger a new notification from a known session and click it: the window returns, that session and history visible,
   no second window/welcome page/keychain request. Also test cold start from a notification and repeated clicks.
4. If a new window still appears, compare with `ps -axo pid,ppid,comm`, the entry logs and `lsof -p PID`:
   whether an un-updated copy launched, lock paths differ, the duplicate really entered awakeFromNib.
   Never delete a live lock file to clear the lock.

## Official references

- [NSApplicationMain](https://developer.apple.com/documentation/appkit/nsapplicationmain(_:_:))
- [finishLaunching](https://developer.apple.com/documentation/appkit/nsapplication/finishlaunching())
- [Nib Files: loading lifecycle](https://developer.apple.com/library/archive/documentation/Cocoa/Conceptual/LoadingResources/CocoaNibs/CocoaNibs.html)
- [runningApplications(withBundleIdentifier:)](https://developer.apple.com/documentation/appkit/nsrunningapplication/runningapplications(withbundleidentifier:))
- [User Notification delegate timing](https://developer.apple.com/documentation/usernotifications/unusernotificationcenter/delegate)
- [Launch Services keys](https://developer.apple.com/library/archive/documentation/General/Reference/InfoPlistKeyReference/Articles/LaunchServicesKeys.html)
- [FlutterAppDelegate source](https://api.flutter.dev/macos-embedder/_flutter_app_delegate_8mm_source.html)
