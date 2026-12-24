<p align="center">
  <img src="macos/Runner/Assets.xcassets/AppIcon.appiconset/app_icon_1024.png" width="120" alt="Pupu">
</p>

<h1 align="center">Pupu</h1>

<p align="center">
  <b>An open-source personal AI agent that lives on your macOS desktop.</b><br>
  A desktop pet with long-term memory, scheduled tasks, computer use and MCP plugins —
  running on whichever model you choose.
</p>

<p align="center">
  <img alt="release" src="https://img.shields.io/badge/release-0.1.35-8b5cf6">
  <img alt="platform" src="https://img.shields.io/badge/platform-macOS%2015%2B%20%C2%B7%20Apple%20Silicon-1f6feb">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-2ea043">
  <img alt="flutter" src="https://img.shields.io/badge/Flutter-Dart-027dfd">
</p>

<p align="center">
  <b>English</b> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.es.md">Español</a> · <a href="README.pt.md">Português</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="#screenshots">Screenshots</a> ·
  <a href="#what-makes-pupu-different">Why Pupu</a> ·
  <a href="#three-modes">Modes</a> ·
  <a href="#many-machines-one-hub">Hub</a> ·
  <a href="#features">Features</a> ·
  <a href="#spaces--apps-that-maintain-themselves">Spaces</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#development">Build</a> ·
  <a href="#data-and-permissions">Permissions</a> ·
  <a href="#phone-access-preview">Phone</a> ·
  <a href="#chat-from-wechat">WeChat</a> ·
  <a href="#linux">Linux</a> ·
  <a href="#license">License</a>
</p>

---

## Screenshots

<p align="center">
  <img src="docs/screenshots/desktop-compact-en.png" width="46%" alt="The compact card on the desktop">
  <img src="docs/screenshots/desktop-expanded-en.png" width="46%" alt="The expanded conversation with the task checklist">
</p>

## What makes Pupu different

Most AI assistants are a tab you visit. Pupu is a **local-first AI companion** that sits on your desktop in the shape of a small character, and keeps the parts that usually get thrown away:

- **Desktop pet, not a chat window.** A draggable character that peeks over window edges, animates while it works, and opens into a conversation only when you click it.
- **Long-term memory that survives restarts.** Local SQLite with source references, project scopes and replacement history. Inspect, edit, pin or forget any fact.
- **Scheduled work, not just scheduled reminders.** Let it run a task every morning, keep approvals and checkpoints across the wait, and recover conservatively when a step fails.
- **Real computer use.** Authorized folders, sandboxed commands with per-command approval, desktop and browser control, web search and weather.
- **Plugins through MCP.** Bring third-party tools and skills in through an Ability Center, and turn each one off without uninstalling anything.
- **Any model you want.** Set up a provider conversationally; keys live in the macOS Keychain, separate from chat history.
- **Reachable from your phone.** The same Mac harness serves a mobile web chat — same sessions, same memory, same grants.
- **Spaces: apps that maintain themselves.** See [below](#spaces--apps-that-maintain-themselves).

Everything runs on your machine. There is no account, no hosted backend, and no telemetry.

## Three modes

Pupu lives on your desktop in three shapes. Switching between them keeps the conversation, the memory and the permissions intact:

- **Desktop pet** — a small character that sits on the desktop and peeks at the screen edge. Click it to open a compact chat card.
- **Island** — a strip pinned along the top of the screen, like a status item. Click the strip to open the conversation, click again to fold it back.
- **Large window** — the full conversation window, with the session sidebar, history and the task checklist.

All three read the same sessions, the same model configuration and the same grants. A switch is a change of shape, not a second agent.

## Many machines, one hub

Put Pupu on each Mac and you end up with as many Pupus as you have machines. Each one is its own agent — its own sessions, its own memory, its own grants — not a window onto a single remote brain.

A page at `http://127.0.0.1:39431/hub` lists them all: which are online, which one is mid-turn, when each was last used. Rename them, remove them, or reconnect a machine whose tunnel address changed. Click a card and you are in that machine's conversation; the conversation page keeps an entry back to the hub.

<p align="center">
  <img src="docs/screenshots/hub-en.png" width="86%" alt="The hub listing four machines, one running a turn and one offline">
</p>

The page listens on loopback only and asks for no account. It can reach nothing except the machines this Mac has already paired with, and a machine that is off simply shows as offline — nothing is queued up for it.

## Features

- **Live 2.0 — native realtime voice and a background agent.** Live starts as voice-only, with screen sharing and computer control as separate switches. It can use OpenAI Realtime, Gemini Live or Qwen Realtime directly, or the standard local voice pipeline with smarter endpointing and higher-quality system voices. Long tasks can be handed to a background agent while you keep talking; Live announces the result when it finishes.
- **Live mode.** Start Live from the composer's Live pill and talk while Pupu watches the active app window and acts on it — clicking, scrolling, typing and pressing shortcuts, preferring accessibility elements over guessed coordinates. It answers aloud, stays in a draggable always-on-top panel across apps, asks before irreversible actions, and runs on ordinary streaming models without a realtime audio model. Speech stays on-device with automatic Chinese/English recognition.
- A draggable desktop character with edge peeking, animation, and a typing pose while working.
- A compact chat card and a resizable conversation window with session history, renaming, Markdown rendering, selection, and message copying.
- Session search by title or by what was said, with matches opening the conversation directly from the sidebar.
- A top-of-screen island mode using the same conversations and preferences.
- Interfaces in Simplified/Traditional Chinese, English, Spanish, Portuguese, Japanese, and Korean, following the Mac or browser language.
- Conversational model setup. API keys are stored in the macOS Keychain, separate from chat history.
- Persistent personality, memory, conversations, and scheduled reminders or actions.
- A shared Ability Center for desktop and paired web clients, with existing abilities enabled by default and revocable feature switches.
- Access to user-authorized folders, project commands with approval, web search, and weather tools.
- On-demand desktop and browser tools. macOS permissions are requested when the corresponding features are used.
- Optional delegation to existing or new Codex conversations, with results returned to the originating Pupu session.
- On-device speech recognition through Apple Speech. Audio is not saved or sent to the language model.
- Two composer modes. **Plan** keeps the turn read-only so investigation cannot change anything; **Triple-think** drafts three passes before answering. Either mode is marked on the message that carries it.
- A task checklist for multi-step work. The assistant keeps the list, the strip above the conversation shows progress and the step in progress, and tapping it lists every step with blocked ones called out.
- WeChat and WeCom channels: link a personal WeChat by scanning a QR code, or a WeCom smart bot with its Bot ID and secret, then chat from the phone — text, voice (transcribed), images and files — and route task reminders there.
- A standalone Linux edition: the same harness runs headless under Docker Compose or Node.js 24, with browser pairing, in-browser model setup, a workspace, document uploads, Spaces and the same channels.

This repository ships the macOS app first; a standalone [Linux edition](#linux) exists too. A mobile client is planned; the native desktop runtime is not portable to mobile as-is.

The current pilot release supports **Apple Silicon Macs running macOS 15 or later**. Intel Macs are not supported by the bundled runtimes. The pilot uses ad-hoc signing and is not notarized; see [pilot installation and limitations](docs/PILOT-GUIDE.md). Building a bundle successfully is not a substitute for testing on a clean target Mac.

## Spaces — apps that maintain themselves

<p align="center">
  <img src="docs/screenshots/space-dashboard-en.png" width="86%" alt="Pupu with a Space open: a local weather and tech-news dashboard">
</p>

A **Space** is a local folder with an `index.html` that Pupu registers as a small app. Dashboards, reports and tool pages live there, and Pupu opens them in their own window.

The part that is different: a Space can carry a **refresh script**. Declare it in the folder's `pupu.json`, attach a scheduled task, and the app keeps itself current — fetch the data, rebuild the page, and a dot appears in the sidebar only when the content actually changed.

```json
{ "refresh": "refresh.mjs", "tasks": ["<scheduled-task-id>"] }
```

So you can ask for "a dashboard of today's weather and tech news, refreshed every morning" and end up with a real, editable local app rather than a one-off answer: your files, your editor, your git. Pupu registers the folder; it never copies or owns your files, and removing a Space does not delete the directory unless you explicitly ask it to.

Pages get a `window.pupuSpace` bridge to trigger their own refresh, report what the user is looking at, or run a declared task.

## Development

Requirements: macOS, Xcode with its command-line tools, a compatible Flutter SDK, and Node.js for installing harness dependencies. Tool versions are pinned in the project configuration and lockfiles where applicable.

The project wrappers expect Flutter at `.dev/flutter` and keep development caches and temporary output under `.dev/`. Place an existing Flutter SDK there before using the wrappers. These local toolchains and caches are not committed.

From the repository root:

```sh
./scripts/flutterw pub get
npm --cache "$PWD/.dev/cache/npm" --prefix harness ci --ignore-scripts
./scripts/flutterw analyze
./scripts/flutterw test
bash -c 'source scripts/dev-env.sh; node --test --test-concurrency=4 harness/test/*.test.mjs'
./scripts/build.sh
./scripts/run.sh
```

To build, replace the current application, and restart it:

```sh
./scripts/update.sh
```

Wait for ongoing work to finish and save any unsent draft before restarting. A failed build does not deliberately close the running application. The update script does not force-kill a process that fails to exit normally.

The release application is written to `build/macos/Build/Products/Release/pupu.app`. Build scripts reuse the same output location and remove obsolete generated products after a successful build. Reusable toolchains and dependency caches remain under `.dev/`.

## Architecture

```text
Flutter presentation -> Agent harness -> Model provider
                       |             |
                       local data    approved tools
```

- `lib/pupu/`: character rendering and animation.
- `lib/main.dart`: desktop interaction and conversation views.
- `lib/agent/companion_harness.dart`: model-independent UI boundary.
- `lib/agent/pi_harness.dart`: communication with the embedded harness process.
- `harness/`: PI sessions, capability registration, memory, scheduling, and tools.
- `macos/Runner/`: native windows, permissions, speech, and operating-system integration.

The macOS application includes a Node runtime for its harness. It does not include a Dart SDK. Editing Dart files only requires text-file access; running Dart or Flutter requires an installed, accessible toolchain.

## Data and permissions

Personality, memory, model configuration, sessions, schedules, and receipts are stored in the application's data directory. API keys are kept in Keychain. Development cleanup does not delete application data.

Long-term memory uses local SQLite with source references, project scopes, replacement history and bounded lexical retrieval. The Memory page supports search, source inspection, editing, pinning and forgetting. Legacy JSON memories migrate on first launch; facts without provenance remain explicitly marked as legacy. Forgetting removes the fact and its replacement family from memory, not the original chat transcript or external backups. No automatic profile extraction or embedding service is enabled. Explicitly saved names and response-language preferences default to fixed memory; fixed facts are guaranteed in applicable requests within the four-entry/length admission limits. Overflow is refused without changing existing memory, and users can cancel fixed status. See [Local memory v1](docs/memory-v1.md) for the design and acceptance boundaries.

Multiple folders can be authorized and reviewed in Settings. Removing a folder revokes that grant; it does not delete files. A parent-folder grant may still cover its descendants.

Project commands have a separate approval and trust flow. The current working directory alone is not a security boundary. The application does not rely on macOS App Sandbox to isolate every tool; native permissions and tool-specific restrictions still apply. Do not grant access to a project or command you do not trust.

Commands default to Seatbelt isolation. `run_command` can explicitly request `execution: "host"` for macOS services or access beyond the command sandbox. The native host asks separately and displays the exact command, working directory, and broader access. Host mode runs as the signed-in user, without administrator elevation; it does not preserve the sandbox's file restrictions. A failed sandbox command is never automatically rerun outside it. The working directory must still be an authorized folder, and timeout, cancellation, output bounds, and environment-secret filtering still apply.

Native and mobile approval prompts offer **Allow once** and an explicitly named **Always allow** scope. Host-command grants cover different commands started from an approved project root and its subdirectories; they never inherit the old sandbox-folder trust. Routine desktop reads and actions can be trusted for one installed application, independently of changing elements, parameters, windows, or process IDs. Application identity/path, provider, and image-sharing capability remain part of the grant. Scripts, component installation, termination, and unbound global operations retain exact-operation approval. Existing exact grants are not silently widened: selecting the new scope requires explicit consent.

See [Ability Center](docs/ABILITY-CENTER.md) for feature switches, scheduling effects and extension conventions.

See [execution approvals](docs/EXECUTION-APPROVALS.md) for the policy and validation scope. Mac and paired web clients share the native grant store and can revoke entries in Settings / Permissions. Removing a project folder removes its host-command grant. Revocation affects subsequent approvals; **Stop** cancels work already running. macOS privacy and Keychain consent remain controlled by the operating system.

Desktop controls require target selection and confirmation. Tool availability does not imply that permissions have already been granted. Availability can differ by operating-system permissions, installed applications, model capabilities, and provider support.

Tool schemas, capability summaries, and usage guidance are derived from the effective registry. Detailed schemas and examples can be requested on demand. See [capability guidance](docs/CAPABILITIES.md).

## Conversation and task behavior

Enter sends a message; Shift+Enter inserts a line break. Up and Down recall recent messages when the composer is empty. Quick actions preserve an unsent draft and its attachments and are disabled while work is active.

Longer jobs are tracked in a checklist (`update_plan`). Each step is `pending`, `in_progress`, `completed`, or `blocked`. While steps remain open the run keeps going instead of stopping after a partial result; it stops when the list is finished, when the remaining steps are all blocked on something only you can supply, or when repeated stops make no progress. A blocked step is reported as waiting on you rather than retried silently.

Hiding Pupu hides its window without cancelling background work. Use the menu's Quit action to exit. Session history remains available after restarting. Model-context compaction does not delete the visible transcript or persistent memory; its budget depends on the configured model and the application's compaction policy.

Transient successor model requests use bounded PI retries against existing tool results. Completed commands are not automatically replayed. If recovery fails, a short interruption status is saved in the original conversation instead of dumping command output into chat. See [command recovery](docs/COMMAND-RECOVERY.md).

A scheduled task survives a failed web, weather or page lookup: the failure goes back to the model as a tool error so it can try another source, and the delivered result is marked as not finally verified instead of claiming a clean finish.

## Codex integration

See [Codex integration](docs/CODEX-INTEGRATION.md) for configurable delegation. An existing local Codex installation and login are required; credentials are not copied into this repository.

The local collaboration CLI can address an existing Pupu session without operating the UI:

```sh
./scripts/pupu sessions
./scripts/pupu notify --session PUPU_SESSION_ID --message-file MESSAGE_FILE --request-id UNIQUE_ID
./scripts/pupu status UNIQUE_ID
```

Notifications are external collaboration data, not new user authorization. File and command access remain subject to the same grants and approvals. Repair collaboration additionally scopes work to the selected authorized workspace; it does not authorize merging, deployment, or pushing by itself.

An optional same-user event bridge can bind existing Pupu and Codex sessions. Configure the binding locally; no developer-specific conversation IDs are part of product configuration. Bridge installation and operational state remain local under `.dev/`.

The bridge primarily follows filesystem and desktop state events. Only pending receipts activate read-only retry checks with backoff. Empty queues do not trigger checks or model requests. Known terminal error states can accept a new callback through the desktop's own guarded admission path; active or unknown states wait. Internal desktop protocol changes can require adapter updates.

Use `scripts/pupu codex-status <request-id>` (or the `codex_delivery_status` tool)
to distinguish an unavailable receiver, a busy conversation, delivery awaiting
acknowledgement, and an uncertain dispatch. Missing receivers are rediscovered
on a fresh connection; receipts retain their original destination and ID.
The bridge cannot create a missing desktop conversation owner. If the desktop
keeps reporting no receiver, restore or restart that client and reopen the
original conversation. Do not create another conversation to resend the same
work. CLI-created tasks use a separate transport and do not validate desktop
callback health.

`queued` means locally enqueued, `delivered` means accepted by the desktop, and `received` means explicitly acknowledged after reading. Uncertain deliveries are retained for review rather than automatically replayed. These states do not imply that a change was reviewed or accepted.

## Phone access (preview)

Pupu can serve a mobile-friendly web chat from the **same Mac harness process**. It shares existing conversation history, model configuration, file grants and tool restrictions. Remote chat does not create a second agent or a second writer for the session files. Mobile history loads the latest 60 messages first; earlier messages remain available in pages. The effective capability catalog identifies the paired web transport and native approval bridge, so remote confirmation is not confused with untrusted web content.

1. On the Mac, open **Settings → Phone remote access** and enable web access.
2. Select **Generate temporary phone link**, then open that HTTPS address on your phone.
3. Enter the 12-digit pairing code shown on the Mac. Codes expire after five minutes and are single-use. Choose a permanent login (the default) or a 24-hour login on the phone. Either can be revoked from the Mac. Clearing browser data requires pairing again.
4. Choose an existing conversation and continue chatting. Approve command execution, folder grants and Computer Use requests inside the web conversation. Window choices include the app's available title and window identity, and the Mac checks the target again before executing.

The service listens only on `127.0.0.1:39431`. The bundled, pinned Cloudflare connector creates an outbound tunnel; no router port forwarding or system service installation is required. The connector is downloaded from Cloudflare's official release during packaging, checked against its pinned SHA-256 digest, and stored only in the ignored development directory and the latest application bundle. Its license is included with the application.

Without a domain, the preview uses a [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/). The hostname changes when the connector restarts, and availability is not guaranteed. Quick Tunnels do not support SSE, so the client polls a bounded event buffer with a cursor. For a stable URL, configure a named Tunnel and an HTTPS hostname, route it to the loopback service, then save that exact HTTPS origin in Pupu's remote settings. Tunnel IDs, tokens and hostnames belong in local configuration, never in the repository.

Pairing is required even when someone knows the URL. The server uses HttpOnly, SameSite cookies (Secure over HTTPS), exact-host and Origin checks, CSRF protection, rate-limited pairing and a restrictive Content Security Policy. Only token hashes are persisted. Pairing codes and model keys are never exposed through the web state endpoint. Application-level confirmations are bound to the initiating device and live run, expire after four minutes, and can only be consumed once. Mac folder and desktop-target checks still run after approval. Command folder trust and exact-operation trust are shared by the Mac and paired phones; existing grants can skip repeated prompts. Host commands never inherit folder trust.

A task admission is saved before it is dispatched. Repeated request IDs return the original receipt; reconnects do not resend tasks or tool calls. Browser-side pending requests keep their original IDs. After a harness restart, unfinished admissions are treated as interrupted and are not automatically replayed. A phone can stop its own active/queued run without cancelling another Mac run.

**Limits:** The Mac must remain online, awake and running Pupu. macOS system permissions (including Accessibility, Screen Recording and the initial Keychain prompt) must be granted on the Mac; a web confirmation cannot replace Apple's system consent. Desktop operations can require an unlocked graphical session. This preview continues existing conversations and provides basic Markdown formatting, but is not screen sharing and does not yet provide web attachment upload or model/key setup. A long task on the shared harness serializes subsequent task execution; read-only history remains available.

## Chat from WeChat

In **Settings → Push channels**, the WeChat row shows a QR code: scan it with WeChat and confirm on the phone. The Mac's Pupu then becomes a private WeChat contact you can message — text, voice (transcribed by WeChat), images and files — and you can route task reminders to that chat. The WeCom row connects a smart bot the same way, using its Bot ID and secret over a long connection.

Channels are optional and independent of each other: each one has its own conversation but shares memory, files and approvals. No public callback URL is needed. **Disconnect** keeps credentials and history for a later reconnect; **Forget** removes local credentials but keeps the chat history. The platform may refuse a proactive push — check the delivery state on the task page.

## Linux

Pupu's harness also runs on its own on Linux, with a browser interface instead of a desktop window: Docker Compose ([`linux/compose.yaml`](linux/compose.yaml)) or Node.js 24, paired from a browser with an admin code, the model configured in the browser, plus a workspace, document uploads, Spaces, WeCom and WeChat channels, and read-only commands with per-command approval. Each Linux instance keeps its own sessions, memory and tasks and does not sync with a Mac. Setup, security notes and the full list of supported operations are in [linux/README.md](linux/README.md).

## Repository hygiene

Do not commit application data, conversation exports, API keys, developer-specific paths, local callback configuration, SDKs, or build products. Keep machine-specific instructions and test artifacts outside tracked documentation. Use relative paths or neutral placeholders in public examples.

## UI development

Read the [UI system](docs/ui-system.md) before changing interface styles. Shared tokens, theme and reusable panels, hints, badges, input surfaces and quick actions live in `lib/ui/pupu_ui.dart`. Reuse them in feature widgets; add exceptions to the specification instead of introducing another local palette or interaction style. `test/ui_system_test.dart` exercises hover, disabled controls and multiline focus, and renders compact/expanded component previews. The phone web stylesheet uses the corresponding semantic color variables with larger touch targets.

Scheduled desktop actions retain approvals and checkpoints across waits. See [scheduled desktop execution](docs/SCHEDULED-DESKTOP.md) for approval binding, conservative recovery, budgets, and current limitations.

Foreground desktop batches distinguish action dispatch from failed observations. See [desktop failure recovery](docs/DESKTOP-FAILURE-RECOVERY.md) for evidence requirements, replay prevention, and deployment limitations.

## Star History

<a href="https://star-history.com/#singrain/pupuagent&Date">
  <img src="https://api.star-history.com/svg?repos=singrain/pupuagent&type=Date" alt="Star History Chart">
</a>

## License

MIT, see [LICENSE](LICENSE).
