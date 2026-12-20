# Windows desktop preview

The x64 preview supports conversational model setup, text chat, local memory and the latest 100 messages of the active conversation. The Windows host accepts only chat, session reads, cancellation, health checks and credential lookup. The model receives memory tools only. Folder access, commands, desktop control, Live, extensions, scheduled tasks, spaces, remote access, messaging channels and the tray are outside this preview.

## Build

Use a Windows x64 checkout with Git, Flutter 3.47.5, the Visual Studio C++ desktop workload and Node 24.14.0 x64 with npm. Start PowerShell in the checkout and run

```powershell
./scripts/build-windows.ps1
```

The script builds the Flutter runner, copies the selected Node executable, stages tracked harness sources from the working tree and installs locked production dependencies inside the bundle. It then runs a loopback model test using the bundled Node. A plain Flutter build does not stage the runtime.

Keep the entire `build/windows/x64/runner/Release` folder together. Start `pupu.exe` from that folder. The app locates its private runtime beside the executable without consulting PATH. No installer or automatic update is included.

## Data and lifecycle

The current user's conversations and configuration live under `%LOCALAPPDATA%\Pupu\data`. Windows Credential Manager stores a generic credential under `Pupu/Model/svc-…` for each provider and endpoint pair. The app asks for the key again if it cannot read that credential. Do not copy the data directory into a distribution.

A second launch in the same Windows session focuses the first window. Closing the window exits the app. The backend exits when its input pipe closes. The preview has no background tray service.

## Validation

The Windows workflow builds the application and checks process startup, duplicate launch, shutdown and restart. Its final step rebuilds with a separate CI-only entry point to exercise credential persistence, a local model fixture and UTF-8 history. That build is for a disposable user profile only. Never distribute the probe build.

Before release, verify the regular bundle on a clean Windows account without development tools. Use a path containing spaces and non-ASCII characters. Connect a model, send a message, close Pupu and open it again. Check the previous reply, a second reply without re-entering the key, and the absence of a leftover backend after exit. Remove the test credential and verify that the next launch requests it again.
