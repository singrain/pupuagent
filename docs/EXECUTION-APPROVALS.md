# Execution approvals

Pupu continues to use PI. Execution policy belongs to the native host and tool adapters, not to a replacement harness or a model prompt.

## Command execution

`run_command` defaults to `execution: "sandbox"`. Seatbelt applies to the command and its descendants. The existing authorized-folder trust applies only to this mode.

For operations that require macOS services or access beyond that sandbox, a tool request can explicitly choose `execution: "host"`. The host presents the exact command, canonical working directory, purpose, and access disclosure. It still requires an authorized working directory. A sandbox error never automatically escalates or replays a command.

Host mode runs as the signed-in macOS user, without administrator elevation. It removes the command sandbox's filesystem and service restrictions. It uses the real user home, discovers installed project toolchains, and keeps configured build caches in the project. Provider-shaped environment secrets are filtered in both modes. Commands must not embed secrets. Timeout, output limits, lifecycle handling, and process-group cancellation remain in effect.

## Persistent grants

Native computer-operation prompts and host-command prompts offer cancellation, approval once, and **Always allow this operation**. A grant is stored only after an affirmative trust response; a cancelled or late-cancelled response cannot create it.

The native host hashes the operation title and canonical JSON of its parameters. Only volatile request/transport identifiers and human descriptions are excluded. Host-command grants bind the exact command, working directory, and execution mode. Computer tools include validated application/process/window identity and exact tool parameters. Window selection grants include the offered window set and selected window. Changed parameters, process identities, or targets require a new approval. Target validation still runs on reuse.

These are grants to repeat an invocation, not immutable snapshots of program files or assurances that external content has not changed. Native system consent, such as Accessibility, Screen Recording, or Keychain access, remains controlled by macOS.

The native UserDefaults store is shared by Mac and web approvals. The model has no grant-creation API. Settings lists operation summaries and supports revocation; the paired web client has the same operation-grant management. Revocation removes future auto-approval; Stop cancels an already running operation. Existing sandbox-folder trust remains separately manageable in Mac Settings.

## Remote approvals

The same native approval helper forwards immutable scope and an explicit trust option through the initiating paired-device/run context. The web client can select only options offered by that pending prompt. It cannot supply a replacement scope or grant arbitrary permissions. Existing authentication, CSRF, Origin, device identity, prompt expiry, target revalidation, and cancellation checks remain enforced.

The authenticated permissions endpoint only lists or revokes existing native operation grants. It cannot add grants. Logging out or losing authentication hides management controls and clears the displayed operation list.

## Validation

- Complete backend suite: 363 tests passed, including explicit host execution, default sandbox denial, no automatic escalation, command cancellation/timeout, native delegation, remote trust/cancellation, and authenticated list/revoke restrictions.
- Complete Flutter suite: 117 tests passed, including grant-list revocation and compact/expanded settings layout. Static analysis passed.
- `scripts/test-operation-trust.sh`: production native fingerprint tests cover request/transport variation, changed command/cwd/mode, changed target/process/parameters, canonical dictionary ordering, and malformed JSON rejection.
- `scripts/test-operation-approval.sh`: production native approval helper with an isolated preference suite and fake remote answers covers allow-once, trust persistence/reuse, revocation, refusal, and cancellation before/during a prompt. It does not display a system sheet or execute commands.
- Isolated browser acceptance confirmed the approval card, cancel path, management dialog, and revocation. All commands and service tests used synthetic files/data; no real user task or account was executed.
- Release compilation and deep strict signature verification passed. Packaging is distinct from restarting an existing running app or testing a real provider/account authorization flow.
