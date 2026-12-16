# General Codex delegation and reporting

Pupu's general entry isn't bound to a developer, project folder or fixed conversation ID, and needs no LaunchAgent from a dev project. Install and log in to a local Codex CLI, or use the executable bundled with the installed Codex client; Pupu doesn't bundle, download or copy Codex credentials. Model cost, account access and tool availability stay with the user's own Codex.

You can tell Pupu directly:

- "Have Codex open a new task in this authorized project, check this change, and tell me the result."
- "Hand these issues to Codex in this conversation ID."
- "Check the task I gave Codex just now."
- "Stop that Codex task."

When the binary isn't found, give the full path to an installed Codex executable and it is saved after local confirmation. Project folders still need authorization first; before dispatch the target, project and full task content are shown. Resuming a CLI session requires explicit local confirmation that the original CLI stopped.

## Four tools

- `codex_task`: fixed `request_id`, `backend: cli|desktop`, `target: new|existing`, `thread_id` for an existing conversation, authorized project `cwd` and `message`. Returns the task ID and real state; enqueued is not done.
- `codex_task_status`: no ID lists the 20 most recent tasks in this Pupu session; with an ID shows state and result; `offset` reads long results in pieces.
- `codex_task_cancel`: requests interruption; executed actions are not undone and nothing is resent.
- `codex_configure`: when auto-discovery fails, sets the path of an installed Codex CLI; never installs, reads keys or rewrites default bindings.

Results return automatically to the originating Pupu session, marked "I am Codex."; messages to Codex are marked Pupu. Returning doesn't rely on the Codex model remembering a callback command. Returns are external data and grant no new permission; ordinary ACKs are not exchanged. Collab turns may continue already-authorized review fixes, new Codex dispatches still need local confirmation; the config tool isn't exposed to background/collab turns.

## How the two adapters differ

1. `cli`: over the official `codex app-server` stdio protocol. Supports new and resumed stopped CLI sessions; uses `workspace-write`, `on-request` and user approval, no unrestricted execution. Command/file change approvals come back to Pupu locally; interactive questions it can't handle are interrupted clearly, asking the user to handle them in the original Codex conversation, never faking answers.
2. `desktop + existing`: delivered through the current client session owner, sent when idle, not taken over by a separate CLI; read-only status and final message for this explicit turnId. Client IPC is a version-specific compatibility adapter, not an official public desktop API; on mismatch it fails without rerunning via CLI.
3. `desktop + new`: created and run via App Server first; after the background owner exits, the result is opened in the client via `codex://threads/<id>`, so two instances never write history at once. No promise that the client window shows live tasks during creation.

CLI and client don't preempt each other arbitrarily. Active CLIs in arbitrary terminals cannot be reliably detected; resuming requires explicit user confirmation. Client owners, Pupu's own concurrent tasks and metadata-marked active sessions are refused or queued. Existing session projects must match the approved project.

## Lifecycle and data

Tasks are stored separately under app data `codex-tasks/`, with fixed target, source, task ID, turnId, state and result. At most 4 independent tasks, serial per conversation; each waits up to 2 hours. Pupu can keep chatting; background Codex activity suppresses App Nap separately without locking input, and execution during sleep is not guaranteed.

Written before dispatch; duplicate IDs aren't re-dispatched, changed args report a conflict. Uncertain connect/result stays `needs-review`; restart marks unfinished tasks `interrupted`, never auto-resuming dispatched work. Stop shows stopping first, then updates after confirming; requesting interruption does not mean undone or proven stopped.

Returns only the final assistant message of this turn — no reasoning, raw tool runs or old session body. Results cached up to 100k chars, `output_truncated` flagged beyond that, readable in the original Codex conversation; returns over 6000 chars read in pieces via the status tool. Failed returns stay pending; queued is not read/handled. If the originating Pupu session was deleted, nothing is redirected.

The old `notify_codex` and `codex_notify` schedules remain compatible with explicit user bindings; they are not the new general task entry. Existing bridges aren't uninstalled or rerouted.

## Verification and pending acceptance

- Isolated fake model + real PI: dispatch one task, wait for the external result to end the turn, result returns to exact origin.
- Real child process stdio: official handshake, events before the admission reply, final message kept.
- Native approval simulation: refusal dispatches nothing, cancel interrupts precisely, per-session serial, cross-session isolated, resume doesn't replay.
- Real installed CLI 0.159.0: isolated CODEX_HOME, no login/model call, initialized, created a read-only test session and read metadata. Actual schema uses `read-only`/`workspace-write`, not copied from another doc version.
- Current client read-only: owner discovery and versioned state receipt pass, no real message sent.
- Real tasks at the user's desk, opening client results, native approvals and login still need on-machine acceptance; the user wasn't at the computer, so no restart or new approval prompt was triggered.

References: [App Server protocol](https://developers.openai.com/codex/app-server), [non-interactive](https://developers.openai.com/codex/noninteractive).
