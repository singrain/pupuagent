# Pupu

Pupu is an experimental macOS desktop companion built with Flutter and a PI-based agent harness. A small animated character is the entry point for conversation, memory, reminders, and tools. The model provider can be changed without replacing the companion.

## Features

- A draggable desktop character with edge peeking, animation, and a typing pose while working.
- A compact chat card and a resizable conversation window with session history, renaming, Markdown rendering, selection, and message copying.
- A top-of-screen island mode using the same conversations and preferences.
- Conversational model setup. API keys are stored in the macOS Keychain, separate from chat history.
- Persistent personality, memory, conversations, and scheduled reminders or actions.
- Access to user-authorized folders, project commands with approval, web search, and weather tools.
- On-demand desktop and browser tools. macOS permissions are requested when the corresponding features are used.
- Optional delegation to existing or new Codex conversations, with results returned to the originating Pupu session.
- On-device speech recognition through Apple Speech. Audio is not saved or sent to the language model.

This is a macOS demo. A mobile client is planned; the native desktop runtime is not portable to mobile as-is.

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

Multiple folders can be authorized and reviewed in Settings. Removing a folder revokes that grant; it does not delete files. A parent-folder grant may still cover its descendants.

Project commands have a separate approval and trust flow. The current working directory alone is not a security boundary. The application does not rely on macOS App Sandbox to isolate every tool; native permissions and tool-specific restrictions still apply. Do not grant access to a project or command you do not trust.

Desktop controls require target selection and confirmation. Tool availability does not imply that permissions have already been granted. Availability can differ by operating-system permissions, installed applications, model capabilities, and provider support.

Tool schemas, capability summaries, and usage guidance are derived from the effective registry. Detailed schemas and examples can be requested on demand. See [capability guidance](docs/CAPABILITIES.md).

## Conversation and task behavior

Enter sends a message; Shift+Enter inserts a line break. Up and Down recall recent messages when the composer is empty. Quick actions preserve an unsent draft and its attachments and are disabled while work is active.

Hiding Pupu hides its window without cancelling background work. Use the menu's Quit action to exit. Session history remains available after restarting. Model-context compaction does not delete the visible transcript or persistent memory; its budget depends on the configured model and the application's compaction policy.

Transient successor model requests use bounded PI retries against existing tool results. Completed commands are not automatically replayed. If recovery fails, a short interruption status is saved in the original conversation instead of dumping command output into chat. See [command recovery](docs/COMMAND-RECOVERY.md).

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

`queued` means locally enqueued, `delivered` means accepted by the desktop, and `received` means explicitly acknowledged after reading. Uncertain deliveries are retained for review rather than automatically replayed. These states do not imply that a change was reviewed or accepted.

## Repository hygiene

Do not commit application data, conversation exports, API keys, developer-specific paths, local callback configuration, SDKs, or build products. Keep machine-specific instructions and test artifacts outside tracked documentation. Use relative paths or neutral placeholders in public examples.
