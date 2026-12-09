# Reusable authorization scopes

Pupu uses native, revocable grants shared by Mac and paired web clients. A phone may choose the scope offered by the Mac; it cannot supply a larger scope or change the command.

## Desktop applications

Routine single actions and `run_steps` use the same application identity, canonical installation path, model provider and image-consent scope as the window-control tools. Opening an installed app through `desktop_open_app` also checks this scope. Allowing an opening once does not create a read/control grant.

Every batch step still checks authorization, target liveness and cancellation. Only the supported ordinary nested actions qualify for reuse. Scripts, installation, app termination, clipboard/global operations and unknown nested actions do not inherit application-wide trust. Multiple applications require separate approval. An image-enabled application grant can cover text-only use; text consent never permits images. A provider/path change requires fresh consent.

Named app selectors for routine calls must resolve uniquely to a running application. The host captures its process identity; `list_windows` and batch actions bind to that approved process before dispatch. Conflicting or ambiguous selectors fail before execution. Window selection is still required when an existing grant cannot identify the requested window.

## Host commands

A new explicit option can authorize commands launched from the current set of authorized folders and their descendants. The full immutable folder list and the unrestricted host-execution implications are shown before consent, on both clients. This is a launch-directory scope, **not a filesystem sandbox**: host commands can access other files available to the macOS user.

Existing single-project grants remain narrow. They are not silently upgraded. New folders never join a saved group automatically. Removing any member folder invalidates the group, so re-adding it cannot resurrect consent. Groups can also be revoked in Mac Settings or the web permissions page. Sandboxed command grants remain separate.

## Validation

- `scripts/manual/test-operation-trust.sh`: production scope construction, nested-action classification, image-consent direction, group membership and invalidation.
- `scripts/manual/test-operation-approval.sh`: production approval helper with isolated preferences and fake phone responses; reuse, denial, cancellation and revocation without touching real user grants.
- Backend tests: named-target binding, step-by-step cancellation, and web approval transport that cannot widen the native scope.

This change keeps existing once/always choices rather than adding a second task-duration authorization mode. It does not classify arbitrary shell text as safe based on command names.
