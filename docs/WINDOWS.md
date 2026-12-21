# Windows desktop preview

The x64 desktop preview supports local model setup, memory, chat, switching sessions with per-session drafts, scheduled reminders and network queries. Each session loads its latest 100 messages. The window menu opens tasks, spaces, WeChat and WeCom binding, web pairing and the multi-device hub. Each PC owns its data and credentials.

Import a folder containing index.html to use a space. The system browser runs the existing sandboxed renderer over loopback. A one-time launch link (60 seconds) opens just that space for up to 24 hours. Reopen it from the menu after a browser reload or an app restart. Changes to space storage are saved in the app profile. Paired browsers can view saved data. Local viewing works with remote access disabled.

The model can list registered spaces. It has no general file access, shell, desktop control, Live, Codex or extension installation tools. Native WebView2 embedding, local attachment selection and automatic updates are outside this preview.

## Build

Use a Windows x64 checkout with Git, Flutter 3.47.5, the Visual Studio C++ desktop workload and Node 24.14.0 x64 with npm. Start PowerShell in the checkout and run

```powershell
./scripts/build-windows.ps1
```

The script builds the Flutter runner, copies the selected Node executable, stages tracked harness sources from the working tree and installs locked production dependencies inside the bundle. It also fetches the Windows x64 cloudflared executable from the latest GitHub release, checks its published SHA-256 digest and runs loopback tests for chat, paired messaging, local spaces and restart recovery using the bundled Node. A plain Flutter build does not stage the runtime.

Keep the entire `build/windows/x64/runner/Release` folder together. Start `pupu.exe` from that folder. The app locates its private runtime beside the executable without consulting PATH. No installer or automatic update is included.

## Data and lifecycle

The current user's conversations and configuration live under `%LOCALAPPDATA%\Pupu\data`. Windows Credential Manager stores a generic credential under `Pupu/Model/svc-…` for each provider and endpoint pair. The app asks for the key again if it cannot read that credential. Do not copy the data directory into a distribution.

A second launch in the same Windows session focuses the first window. Closing the window exits the app. The backend exits when its input pipe closes. Minimizing hides the window when the tray icon is available. Left-click the tray icon or click the pet to restore the window. Right-click the tray icon to toggle the pet. Drag the pet to move it. Tasks and messaging remain active while minimized. Exiting stops them.

## Validation

The Windows workflow builds the application and checks process startup, duplicate launch, shutdown and restart. Its final step rebuilds with a separate CI-only entry point to exercise credential persistence, a local model fixture and UTF-8 history. That build is for a disposable user profile only. Never distribute the probe build.

Before release, verify the regular bundle on a clean Windows account without development tools. Use a path containing spaces and non-ASCII characters. Connect a model, send a message, close Pupu and open it again. Check the previous reply, a second reply without re-entering the key, and the absence of a leftover backend after exit. Remove the test credential and verify that the next launch requests it again.

Also check pet hover and dragging across displays, Explorer restart and tray recovery, switching chats with unsent drafts, a minimized reminder, and a recurring task after restart. Import a space, edit it, reopen it, and check the saved data from a paired phone. Test both tunnel and fixed URL connections, revoke the device, then check the local hub. With test accounts, verify WeChat and WeCom binding, inbound messages and scheduled delivery before and after reboot.
