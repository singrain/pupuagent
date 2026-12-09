# Execution approvals

Pupu continues to use PI. Execution policy belongs to the native host and tool adapters, not to a replacement harness or a model prompt.

## Command execution

`run_command` defaults to `execution: "sandbox"`. Seatbelt applies to the command and its descendants. The existing authorized-folder trust applies only to this mode.

For operations that require macOS services or access beyond that sandbox, a tool request can explicitly choose `execution: "host"`. The host presents the exact command, canonical working directory, purpose, and access disclosure. It still requires an authorized working directory. A sandbox error never automatically escalates or replays a command.

Host mode runs as the signed-in macOS user, without administrator elevation. It removes the command sandbox's filesystem and service restrictions. It uses the real user home, discovers installed project toolchains, and keeps configured build caches in the project. Provider-shaped environment secrets are filtered in both modes. Commands must not embed secrets. Timeout, output limits, lifecycle handling, and process-group cancellation remain in effect.

## Persistent grants

Native computer-operation prompts and host-command prompts offer cancellation, approval once, and an explicit reusable scope. A grant is stored only after an affirmative trust response; a cancelled or late-cancelled response cannot create it.

V2 host-command grants bind the authorized project root, covering different commands started from that root and its subdirectories. The dialog explicitly states that host commands can access files and services beyond the root; it is an approval scope, not filesystem containment. An existing parent-root grant still applies when a nested folder is also authorized. Removing the root prunes its grant.

V2 application grants cover routine reads and actions for an installed app, keyed by bundle identity, canonical app path, provider identifier, and image-sharing capability. Changing element tokens, text, coordinates, window IDs, process IDs, or descriptive context does not re-prompt. Live target, window, token, cancellation and per-run limit checks still execute. Ambiguous window selection remains a real choice; an existing grant does not guess between several new windows. Scripts, installation, app termination, and unbound/global operations retain exact-operation approval. Snapshot/capture reference bindings carry the previously validated app identity into token-based calls.

V1 exact grants remain valid only for their original exact invocation. They never turn into project/app grants without a new affirmative user choice. Broad and exact grants share one revocable native store and are displayed with their actual scope. The model and web client cannot manufacture grant scopes.

These grants do not freeze program files or guarantee that external content has not changed. Native system consent, such as Accessibility, Screen Recording, or Keychain access, remains controlled by macOS.

The native UserDefaults store is shared by Mac and web approvals. The model has no grant-creation API. Settings lists operation summaries and supports revocation; the paired web client has the same operation-grant management. Revocation removes future auto-approval; Stop cancels an already running operation. Existing sandbox-folder trust remains separately manageable in Mac Settings.

## Remote approvals

The same native approval helper forwards immutable scope and an explicit trust option through the initiating paired-device/run context. The web client can select only options offered by that pending prompt. It cannot supply a replacement scope or grant arbitrary permissions. Existing authentication, CSRF, Origin, device identity, prompt expiry, target revalidation, and cancellation checks remain enforced.

The authenticated permissions endpoint only lists or revokes existing native operation grants. It cannot add grants. Logging out or losing authentication hides management controls and clears the displayed operation list.

## Validation

- Prior V1 complete backend suite: 363 tests passed, including explicit host execution, default sandbox denial, no automatic escalation, command cancellation/timeout, native delegation, remote trust/cancellation, and authenticated list/revoke restrictions.
- Prior V1 complete Flutter suite: 117 tests passed, including grant-list revocation and compact/expanded settings layout. Static analysis passed.
- `scripts/manual/test-operation-trust.sh`: production native fingerprint tests cover request/transport variation, changed command/cwd/mode, changed target/process/parameters, canonical dictionary ordering, and malformed JSON rejection.
- `scripts/manual/test-operation-approval.sh`: production native approval helper with an isolated preference suite and fake remote answers covers allow-once, trust persistence/reuse, revocation, refusal, and cancellation before/during a prompt. It does not display a system sheet or execute commands.
- Isolated browser acceptance confirmed the approval card, cancel path, management dialog, and revocation. All commands and service tests used synthetic files/data; no real user task or account was executed.
- Release compilation and deep strict signature verification passed. Packaging is distinct from restarting an existing running app or testing a real provider/account authorization flow.

## V2 regression coverage

Production native-helper fixtures verify that different commands/subdirectories reuse a project grant, routine app operations reuse a grant across changed parameters, another project/app/provider requires consent, revocation restores prompts, and legacy exact grants do not broaden. Scope tests also cover removal of authorized roots, nested-root matching, and image/path isolation. Backend tests cover snapshot/capture reference propagation and explicit target precedence. All execution tests use synthetic files and sessions.

V2 validation: complete backend 364/364, Flutter 128/128, static analysis, native scope/helper fixtures, and Release compilation passed. Persistent choices were tested only in an isolated preference suite; real user grants were not pre-created or widened by the test.
