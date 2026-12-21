# Windows desktop preview

The x64 desktop preview supports local model setup, memory, chat, switching sessions with per-session drafts, scheduled reminders and network queries. Each session opens on the latest 100 messages. Load older messages on demand or use Ctrl+F to search titles and message text. Select a result to jump to the matching message, then return to the latest conversation. Ctrl+N starts a chat. The window menu opens tasks, spaces, WeChat and WeCom binding, web pairing and the multi-device hub. Each PC owns its data and credentials.

Import a folder containing index.html to use a space. The system browser runs the existing sandboxed renderer over loopback. A one-time launch link (60 seconds) opens just that space for up to 24 hours. Reopen it from the menu after a browser reload or an app restart. Changes to space storage are saved in the app profile. Paired browsers can view saved data. Local viewing works with remote access disabled.

## Chat attachments

Choose files, drop them onto the window or paste files and screenshots with Ctrl+V. Use local drive paths. Each draft accepts up to five items, 10 MiB each and 20 MiB combined. Plain text is limited to 256 KiB. PDF, DOCX and XLSX text extraction uses the shared backend. Image input requires a compatible model. Unconfirmed attachments stay in the draft for review and retry. Drafts are held in memory while switching chats and are lost on exit.

## Local assistance

Use the microphone button to invoke Windows voice typing in the composer. Review the text before sending. The speaker reads the latest reply through Windows speech synthesis. The stop button interrupts playback. The system language packs and dictation settings determine availability.

Live opens a temporary loopback page in the default browser. Select a display or window, inspect the preview and choose one frame. Capture stops on selection. Only that JPEG is added to the current draft, and only sending the message submits it to the configured model. Removing the draft discards it. The local receiver expires after three minutes. Use a browser with display capture support. Continuous model streaming and remote input are outside this preview.

For a multi-step file task, approve folder access and select a local folder. The grant lasts for the current foreground reply only. Pupu can list folders, read UTF-8 text up to 128 KiB, find literal matches in a file, and count LF characters or calculate SHA-256 for files up to 64 MiB. Names and requested data can reach the configured model. Choose a narrow folder. The grant excludes the Pupu data directory, dot-prefixed paths, symbolic links, junctions and hard-linked files.

Each save shows the local path and the proposed text. Replacements also show the old text. Review both before approving. Saves require an existing parent directory and support TXT, Markdown, CSV, TSV, JSON and JSONL up to 128 KiB. New files require hard-link support on the selected volume. Changes during review invalidate the preview. With concurrent editors, check the resulting file before relying on it.

For a one-off inspection or window action, choose the target each time. Folder listing returns at most 100 immediate names and directory flags. File operations return the byte count and either a SHA-256 digest or the number of LF characters for a regular file up to 64 MiB. Window actions request minimize, maximize or restore after checking the selected window and process. Window titles and absolute paths stay local. Paired browsers, messaging channels, delegated turns and scheduled tasks do not receive these tools. There is no arbitrary shell, keyboard automation or WebView2 host.

## Extensions and Codex

Ask in local chat to search for an extension, add a public HTTPS MCP endpoint or install a Skill from a repository. Review the source and file list before approving. Installations and Skill updates start disabled. Ask to test or enable the extension, then start another turn to use it. Enabled services receive tool arguments and are available to scheduled work and paired chats. Local MCP commands and custom headers are unsupported. Enabled Skills provide instructions, without executing bundled scripts.

Always allow applies to connection tests and switches for that extension and source on this PC. Ask to revoke it in local chat. Updates, removal and installation require separate confirmation. Remote chats cannot administer extensions.

For Codex collaboration, install and sign in to the native Codex CLI separately. Ask in the Windows chat to have Codex review a project. Pupu looks for codex.exe on PATH and otherwise opens a picker. Review the executable, project folder, task and read-only or workspace-write mode each time. The CLI starts a new thread using its own account. The final answer returns to the current chat and the configured Pupu model. Additional approvals are not granted. If the five-minute wait expires, Pupu requests an interruption. Check the project before retrying a task whose result is unknown. Existing Codex Desktop conversations and background callbacks are outside this preview.

## Build

Use a Windows x64 checkout with Git, Flutter 3.47.5, the Visual Studio C++ desktop workload and Node 24.14.0 x64 with npm. Start PowerShell in the checkout and run

```powershell
./scripts/build-windows.ps1
```

The script builds the Flutter runner with the app-local Visual C++ runtime, copies the selected Node executable, stages tracked harness sources from the working tree and installs locked production dependencies inside the bundle. It also fetches the Windows x64 cloudflared executable from a pinned GitHub release, checks its published SHA-256 digest and runs loopback tests for chat, paired messaging, local spaces and restart recovery using the bundled Node. A plain Flutter build does not stage the runtime.

## Installation and rollback

The build creates a versioned ZIP and a SHA-256 file under `build/windows-download`. To obtain a test build, select **Windows desktop** in GitHub Actions and run it on the desired branch. A successful run links to the x64 artifact in the job summary for 14 days. Extract the outer artifact first. Check the inner ZIP against the digest in the summary. Only the normal release build is packaged, before the credential test executable is built.

The build ZIP contains `install.cmd`, `rollback.cmd` and the complete app. The archive is unsigned. Use a trusted source and check the published checksum before running anything. File hashes detect corruption but do not authenticate a publisher.

1. Extract the complete ZIP into a new folder outside the install directory. Close Pupu before switching versions.
2. Run `install.cmd` for a first install or a manual update. It verifies the bundle, copies it to a fresh directory under `%LOCALAPPDATA%\Programs\Pupu\versions`, verifies the copy and replaces the per-user launcher. No global Node installation is required.
3. Open `%LOCALAPPDATA%\Programs\Pupu\Pupu.cmd`. Keep any shortcut pointed at the launcher. Opening the extracted `pupu.exe` directly bypasses version selection.
4. If startup or a smoke test fails, close the app and run `rollback.cmd` from the extracted bundle. Restart via the launcher. Rollback verifies the previous version before switching. It does not restore application data or reverse database migrations.

The launcher retains the current and previous version IDs. Earlier and incomplete directories are left untouched. There is no automatic network update, signing or background cleanup.

## Data and lifecycle

The current user's conversations and configuration live under `%LOCALAPPDATA%\Pupu\data`. Windows Credential Manager stores a generic credential under `Pupu/Model/svc-…` for each provider and endpoint pair. The app asks for the key again if it cannot read that credential. Do not copy the data directory into a distribution.

A second launch in the same Windows session focuses the first window. Closing the window exits the app. The backend exits when its input pipe closes. Minimizing hides the window when the tray icon is available. Left-click the tray icon or click the pet to restore the window. Right-click the tray icon to toggle the pet. Drag the pet close to either side of a display to snap it to the work area. The pet reacts to local chat activity and rests after three idle minutes. Hover to wake it. Tasks and messaging remain active while minimized. Exiting stops them.

## Validation

The Windows workflow extracts the ZIP, installs twice and rolls back using the same version in a path containing spaces and Chinese characters. It runs the packaged command files, starts the installed copy, verifies that the private Node runtime serves the hub, and checks the pet, duplicate launch, shutdown and restart. Tray hiding requires Explorer. The automated switch test does not cover migration between different versions. A separate step rebuilds with a separate CI-only entry point to exercise credential persistence, a local model fixture and UTF-8 history. That build is for a disposable user profile only. Never distribute the probe build.

Before release, verify the regular bundle on a clean Windows account without development tools. Use a path containing spaces and non-ASCII characters. Connect a model, send a message, close Pupu and open it again. Check the previous reply, a second reply without re-entering the key, and the absence of a leftover backend after exit. Remove the test credential and verify that the next launch requests it again.

Also check pet hover and dragging across displays, Explorer restart and tray recovery, switching chats with unsent drafts, a minimized reminder, and a recurring task after restart. Import a space, edit it, reopen it, and check the saved data from a paired phone. Test both tunnel and fixed URL connections, revoke the device, then check the local hub. With test accounts, verify WeChat and WeCom binding, inbound messages and scheduled delivery before and after reboot.

On a clean machine, test both denial and approval for each picker. Change or close a target before confirming. Verify that no action is applied to a replacement window. Test cancellation during preview, voice input, stopping playback and a one-frame question with an image-capable model. Install a second build, restart, roll back and confirm the model, sessions and bindings survive.
