# Durable scheduled desktop execution (phase 1)

Scheduled actions use the existing PI engine and desktop/command approval helpers. A host-created `ScheduledExecution` carries authority through `AsyncLocalStorage`; a model-supplied task ID, notification, or forged runtime cannot enable desktop tools. Ability switches and native macOS permissions still apply. Scheduled memory mutations, new Codex delegation, and creation/cancellation of other tasks remain unavailable. Existing bound Codex notifications and read-only delivery/task status remain available.

## Lifecycle

`pending → running → completed`, or one of these durable states:

| State | Meaning | Continuation |
| --- | --- | --- |
| `waiting_approval` | Native host has produced a concrete approval scope | Review in the Mac task page or explicitly bind a paired phone and review there |
| `waiting_environment` | Mac locked or the target is unavailable before dispatch | Unlock can resume a lock wait; otherwise explicitly retry after restoring the environment |
| `needs_verification` | An effect may have happened, a resumed batch is ambiguous, or effect evidence is insufficient | Inspect the actual result; no automatic effect replay |
| `budget_exhausted` | Persistent execution budget reached | No automatic budget reset or continuation |
| `cancelled` | User stopped or denied the task | Terminal for this execution |

Waiting aborts the current PI run and releases the engine lane. The scheduler retains the original goal, origin session, frozen task version, approval request, action journal, and cumulative budget in `tasks.json`. Approved tasks re-enter the normal scheduler; approval does not directly execute an action. A fresh driver/observation is required, and old snapshot tokens are not authority.

The task page is the Mac review entry point. The phone page polls for waiting tasks and keeps an open window selection stable between unchanged polls. System privacy permission dialogs must still be handled on the Mac.

## Approval identity

The native host computes the scope from the real operation, arguments, current target choices, and current grant revision. The model cannot choose this scope. The host first probes even when an existing persistent grant already permits the operation. A second request must match the current probe; native target validation still runs before dispatch.

A pending decision is bound to the task ID, task version, approval ID, expiry, and an offered window. Multiple windows require a selection. A phone must be explicitly bound to the task; its pairing and binding are checked again at dispatch. Revoked devices, stale decisions, duplicate decisions, changed task text/occurrence, changed targets, and changed grants cannot silently authorize work. Requests expire after 24 hours and require a fresh probe. Once-only consent is task-scoped; choosing Always Allow uses the existing native persistent-grant policy.

## Counter recovery

The scheduler runs one action slice at a time. During a slice, provider and read-only tool counters are checkpointed in `task-counters.json` without rewriting the complete task list. Recovery merges only increasing values for a running task whose ID, frozen version and slice ID all match. Keep both files together in backups. Side effects, approvals, delivery and final states still require full saves to `tasks.json`. An older installation reading only the full file may miss the latest read counters after an interrupted run.

## Effect and budget accounting

- Journal writes precede side effects. Returned exact tool calls use historical results; observations are always fresh. Native action fingerprints additionally prevent changing a tool-call ID, control ID, or grant epoch from replaying the same operation.
- Unknown/started records after a crash override an older “no side effect” checkpoint. Denial or uncertainty stops alternative command/Codex paths too.
- Driver return is not proof of effect. An unconfirmed desktop effect blocks completion until stable `verify_state` evidence for a concrete element on the exact numeric process/window is available. A generic “window exists” check cannot certify it.
- The persistent budget for each scheduled occurrence is 120 provider requests, two hours of active execution, and 60 driver calls. Waiting time is excluded; crash time is charged conservatively. Resuming, retrying, restarting, or renewing a desktop lease never resets that budget. Each new scheduled occurrence gets a fresh budget and journal after the previous one has settled. Unresolved effects prevent advancement.
- `run_steps` retains native per-step checks/approvals. If a later step suspends, the whole batch is not automatically replayed; semantic action guards may require manual verification. Prefer separate explicit steps for resumable scheduled workflows.
- Snapshot-token/index/reference based full-catalog mutations cannot survive a new driver safely. Scheduled calls return `stable_target_required` before approval/dispatch; use the legacy fresh-element flow or `run_steps` with stable app/window and role/name selectors. This phase does not silently treat two snapshot tokens as the same authorized element.
- Opaque `run_script` reserves its complete bounded `max_calls` allowance before execution, including reads, capped by the remaining task budget. Internal calls are not individually checkpointed. This is conservative accounting, not arbitrary script checkpoint/resume.
- Journaled text results are bounded; screenshots are not copied into the task journal. Full tool/session history remains separate. Historical results must not be presented as a current observation.

## Desktop lease status

`desktop_status` reports structured state. `lease_expired`, `idle_expired`, and `operation_limit` are renewable only before an action was dispatched. Renewal clears driver references, not action deduplication, and requires current authorization/fresh observation. `user_denied`, `aborted`, `driver_disconnected`, `result_unknown`, and other stop reasons do not automatically renew. A dispatched timeout is uncertain, never an ordinary renewable expiry.

## Validation and release boundaries

Tests use isolated stores, fake native responses/drivers, a local fake model provider with the real PI SDK, and the production Swift approval function with fake responses. They cover persistent waits, queue release, cumulative budgets, crashes, device/window/version binding, revocation, native grant probes, semantic deduplication, completion evidence, and Mac/web UI decisions. Real locked/unlocked desktop effects, actual paired-phone use, and clean-machine macOS permission prompts still need user acceptance. Passing fixtures or compilation does not establish those results.

This phase does not unlock the Mac, operate unavailable locked-screen UI, grant macOS privacy permissions remotely, guarantee arbitrary script resume, or implement distributed exactly-once external effects. Unknown effects remain visible for verification.

To roll back before deployment, revert the implementation commit. Do not delete task data or reset uncertain records to pending. An older executable does not understand these waiting states and must not be used to resume them automatically.
