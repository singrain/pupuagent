# Desktop step failure recovery

This change only repairs foreground full-catalog failure classification. It does not add automatic lease renewal, increase budgets, enable new scheduled-task behavior, or implement long-task stage B.

## Request, action and verification are different

The existing `desktop.dispatched` and `desktop.result` describe the **component request**, not a nested click. They retain their previous meaning for compatibility and now include `dispatchScope: "component_request"`. `desktop.outcome` / `details.desktopOutcome` provide separate fields:

| Field | Meaning |
| --- | --- |
| `componentRequest` | `returned`, `unknown`, or `not_dispatched` |
| `action` | `returned`, `not_dispatched`, or `unknown`; return does not prove a business effect |
| `verification` | `mismatch`, `not_run`, or `unknown` on these failure paths |
| `phase` | Structured `find`, `wait_for`, `action`, `expect`, or null if not provable |
| `reason` | `precondition_unmet`, `observation_mismatch`, `observation_unavailable`, `action_failed`, or `result_unknown` |
| `recoverable` / `nextStep` | Whether bounded observation is available; never a new permission |

The adapter is pinned to Cua Driver 0.35.4. Pupu already splits `run_steps` for separate host checks. For each resulting single-step call, it validates `ok:false`, `total:1`, `executed:1`, `failed_step:0`, and the corresponding indexed step's tool, phase and code against the submitted action/check. In the upstream implementation **`executed` counts attempted reports, including the failed step**. It is not an action counter. A message such as “0 step(s) ran” is never parsed as dispatch evidence.

Structured `find` / `wait_for` failures occur before the current action; a structured `expect` failure can occur after that action returned. Earlier successful batch steps remain separately preserved. A bare `isError`, missing/contradictory envelope, refusal, unsupported phase/code, or action failure cannot become a safe precondition failure by matching diagnostic prose. Errors without usable evidence remain unknown.

## Bounded recovery

For recognized observation/precondition mismatches, recovery additionally requires:

- one exact process/window supported by the original native-approved identities, including bundle ID and process launch time;
- the native host's current authorization revision;
- successful native revalidation before approval, before dispatch and after the recovery read, with the Mac unlocked and target still alive.

If these cannot be established, the action evidence is preserved but recovery fails closed. In particular, an app-name-only request whose failed report provides no exact window does not silently authorize reading a guessed window. Prefer an already observed explicit `pid` / `window_id` when constructing a batch.

While recovering, only `get_window_state` and `verify_state` on that exact target are available; the screenshot option is disabled for the state read. Unrelated desktop paths, commands and new Codex delegation cannot bypass it. A fresh snapshot or a stable verification of a concrete element is required before considering another authorized action. A trivial “window exists” assertion does not clear the recovery gate. Every later action still goes through native approval/target checks.

The failed batch stops immediately. Returned actions are retained in the duplicate-call journal. For stable named actions in a failed/partial batch, a normalized action/target fingerprint also blocks replay under another call ID, assertion or syntax alias. When a batch fails, a returned opaque-token action without a safe semantic identity enters terminal `needs_user_review` with `nextStep: request_user_review`. The driver is released and further reads and writes are blocked, so the model cannot burn its budget on observations that will never reopen execution. Its returned-action evidence remains intact. This is conservative recovery, not a guarantee of exactly-once effects for arbitrary equivalent scripts or changed arguments.

Read recovery reuses the current driver and lease. It does not renew the absolute deadline, reset operation counters, clear deduplication, or replay the failed batch. User denial, revocation, stop, target/identity ambiguity, driver disconnection and uncertain effects remain barriers. A failed recovery revalidation suppresses the result rather than presenting it as a current authorized observation. As with any non-atomic desktop interface, a window or lock state can change during an in-flight read; the post-check prevents returning that result, but cannot retroactively undo an already-dispatched read.

Scheduled executions retain their existing fail-closed behavior. No task scheduler, durable task budget or scheduled approval policy is changed here.

## Validation and deployment

Tests use synthetic protocol results, a fake native host/driver, the real PI SDK with a local fake model provider, and production native pure-check fixtures. They cover partial batches, failure phases, malformed/text-only errors, replay protection, scope drift, denial, absolute lease/counter preservation, and command/Codex bypass attempts. The native implementation is compiled into an independent validation bundle without replacing or restarting the development app.

Actual Safari/Reddit errors and real lock/revocation races have not been reproduced on user content. The structure was verified against the pinned official source, not collected by logging real window contents. A new full application build is required to deploy the native revision checks; replacing only the JavaScript does not supply that host capability. Older hosts fail closed.

Source references: [batch execution and phase reports](https://github.com/trycua/cua/blob/cua-driver-rs-v0.35.4/libs/cua-driver/rust/crates/cua-driver-core/src/batch_tools.rs), [upstream phase regression tests](https://github.com/trycua/cua/blob/cua-driver-rs-v0.35.4/libs/cua-driver/rust/crates/cua-driver-core/src/batch_tools/flow_tests.rs), [error-envelope normalization](https://github.com/trycua/cua/blob/cua-driver-rs-v0.35.4/libs/cua-driver/rust/crates/cua-driver-contract/src/outputs.rs).
