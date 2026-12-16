# Model connection recovery after commands

A command returning is not the turn finishing. Tool results stay in PI's original session; when a later model request fails, do not resend the user's original request or re-run completed commands.

- Use PI's native limited request retries (max 2), continuing from current context and completed results. Only retry errors PI deems recoverable, no extra whole-task replay loop.
- Retry eligibility resets at the start of each model request; once that request has output text to the user, its auto-retry is off to avoid stitching duplicate partial answers. Earlier progress text doesn't affect later request retries.
- User stop, watchdog termination, auth errors and unrecoverable errors are not bypassed. After quota exhaustion say the turn wasn't finished; never report done falsely.
- When command results exist but the reply ultimately fails, append a `pupu-run-interrupted` host status entry; only normalised error class, command count and short hint. It is UI history, not model instructions or an answer in context.
- Both windows and restarted reads use the same persisted state; raw tool results stay in the PI log. Chat no longer pastes the whole command JSON; status entries keep no provider body, keys or command output copies.
- If an interrupt happens in a designated collab session, the status goes there without changing the user's selected session.

Regressions use the real PI SDK, a local fake model and an isolated data root, covering 503 recovery after progress text, retry exhaustion, dropped half reply, manual stop, commands run once, history re-read and restart. Real provider stability is not verified.
