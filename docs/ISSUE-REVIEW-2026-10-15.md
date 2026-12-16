# Pupu self-check issue review (2026-10-15)

Checked current source item by item against the screenshots; the persona's self-description was not taken as proof. Tests used only synthetic data or local fake models.

| Item | Checked and handled |
| --- | --- |
| 1. Web pages decoded as UTF-8 only | True. Now supports Content-Type charset and HTML meta encoding declarations, covering GBK/GB18030; unknown encodings error clearly. |
| 2. Narrow reminder parsing, no time tool | Narrow parsing was true; now supports `1min后跟我打个招呼`, 叫我, English units, etc. Each model request already carried the current time, so time info wasn't wholly absent; added `current_time` to re-read real time in long tasks. |
| 3. Task validation shared one error | True. Now reports type, empty title/content, length, missing timezone, invalid date, past time and repeat interval separately. |
| 4. No recovery from corrupt JSON | Previously only missing files were handled. Now every app JSON keeps one previous valid backup; persona/model/memory restore from it when available, keep the corrupt original and show a recovery notice. Without a valid backup nothing is reset. Task storage isn't auto-rolled back, so executed tasks don't run again from pending. PI history is JSONL and isn't the same as AppStore JSON; real history wasn't rewritten. |
| 5. File search only the first directory | True. Now walks all authorized folders by default; explicit path stays inside it, nested grants dedupe, shared search budget. Relative read/write paths still use the first folder. |
| 6. Exa without cache/backoff/own key | True. Added a 30-entry, 60s memory cache and 60s cooldown after rate limiting, no persisted queries. Own-Exa-key entry isn't implemented (needs Keychain and interaction design); no new service. Native search priority kept. |
| 7. Custom model capacity relies on endpoint whitelist | True; a conservative policy to avoid wrong numbers, no same-name proxy model assumed 1M. Verified endpoints still use 1M. Other services need trusted metadata or explicit capacity, later. |
| 8. PI auto-retry disabled | True. Enabled up to 2 exponential retries for retryable model errors; stops auto-retry once streaming output started to avoid stitched answers. Connection probes don't retry. Simulated 429 confirmed completed tools run once. |
| 9. Tasks/notices only grow, replay on restart | Partly a misread: acknowledging a notice removes it; only unacknowledged notices replay (anti-miss design). Tasks keep history; no archive yet — later add explicit archive, never auto-delete user records. |
| 10. Two sources for persona and abilities | True, old built-in template had ability text. The template now defines persona only, tools at runtime are authoritative; saved personas aren't rewritten directly, a runtime scrub removes exactly matching known old ability sentences. Actual abilities and grants come from runtimeInfo and tool definitions. |
| Hourly weather | Only current and daily forecasts existed — a gap, not claimed otherwise; hourly can be added later. |
| Memory editing | The claim was incomplete: remember, view and forget by keyword existed. No single-entry atomic edit; added later. User memory wasn't changed this round. |
| Task archive | Not implemented — a management gap. Tasks and related sessions kept, nothing cleaned without asking. |

Selection: Markdown used a separate SelectableText per block; now one SelectionArea shares selection across headings, paragraphs and lists; cross-block drag and Command+C verified. Each reply has its own selection; no cross-message selection.

Command capability later: originally only PI file tools were registered, no bash/command, so tests and Git couldn't run. Added run_command -> Flutter host -> native per-call confirm -> a command worker inheriting App Sandbox; no third-party plugin, no sandbox removal. Working dir must be inside authorized folders and is re-checked after approval; commands inherit all grants, so cwd is not full isolation. Tests used only self-made directories and a local bare remote, no real push. Background tasks don't get run_command.

## Later: high-priority hardening on pupu/fixes (same day)

These items were marked later in this review and are now implemented on `pupu/fixes` in the `Personal Agent-pupu` tree:

- **Atomic single-entry memory edit**: entries carry stable ids (old ones get ids on load), edited in place; forget deletes only the matched one, multiple hits list candidates. Chat supports 改记忆 old -> new, and the model gets `edit_memory`.
- **Over-broad sensitive regex**: narrowed to real key/password shapes; ordinary preferences mentioning token can now be saved.
- **Custom capacity**: contextWindow / maxTokens / modelMaxOutput can be declared in config, validated and preferred over the fallback, output clamped to the window.
- **Hourly weather**: weather_query returns about 48 hours of hourly precipitation, probability and codes by default.
- **Task archive**: tasks.json keeps the newest 200 finished tasks and 50 unread notices, older ones go to tasks-archive.json.
- **Images and binaries**: file_read returns a sentence instead of raw bytes to a text-only model.
- **Persona ability sentences**: stripped by shape rather than exact strings.

Round four (same day, separate commit):

- **Command cache could be committed**: `.pupu-runtime/` added to `.gitignore`; it used to hold only empty dirs so git stayed silent.
- **Archived tasks lacked session titles**: `taskSessionTitles()` now reads both tasks.json and tasks-archive.json.
- **Re-setting a model lost config**: same service/address/model keeps capacity; changing any one clears the declaration. Picking a named service clears an old custom endpoint.

Round five (same day, separate commit, audit-focused):

- **Credential env scrub missed some (defence in depth, re-characterised)**: the harness regex anchored on name endings; a worker inheriting env would keep `AWS_SECRET_ACCESS_KEY` / `AWS_ACCESS_KEY_ID` / `GOOGLE_APPLICATION_CREDENTIALS`. Expanded to API_?KEY / ACCESS_KEY / KEY_ID / SECRET_KEY / PRIVATE_KEY / PASSWD / CREDENTIALS, extracted `scrubbedEnvironment()` with unit and end-to-end tests (PATH, HOME, npm_config_cache kept). This block had no coverage before.
  **Correction**: the earlier wording that it would be passed as-is to a user-approved command was inaccurate. The native host rebuilds the environment as `process.environment = [PATH, HOME, LANG]`, so the worker never sees those variables on the real path; this is a defence-in-depth gap, not a live leak. The command section above already said the host passes no credentials; the audit hadn't read that first.
- **Committed file audit**: 90 files, no credential-shaped filenames, largest entry 1.3MB, nothing improper found.
- **Addendum (sixth commit)**: the widened scrub still missed `SECRET_KEY` / `PRIVATE_KEY` shapes (`DJANGO_SECRET_KEY`, `SSL_PRIVATE_KEY`). Added and tested. Lesson: shape-based scrubbing tends to remember only familiar names.

Test results and gaps are in the same-day VERIFICATION.md; other conclusions hold.
