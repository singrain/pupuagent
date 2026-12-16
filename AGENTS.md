# Agent guidelines

These rules apply to every agent that edits this repository — Pupu, Codex, or
anything else — and to humans too.

## Language

English is the baseline for everything committed here:

- Code comments, doc comments, documentation files and commit messages: English.
- `README.md` is the source README. The translated READMEs (`README.zh-CN.md`,
  `README.es.md`, `README.pt.md`, `README.ja.md`, `README.ko.md`) stay in their
  own language and are updated in the same change whenever `README.md` moves.

These are content, not documentation, and are never translated by hand:

- User-facing interface text is written as `tr('…')` with a Chinese source
  string; the six translations live in `harness/remote/remote-web/localization.json`
  (the Swift side reads the same file). Change entries there and run
  `node scripts/check-localization.mjs`.
- Model-facing prompts and skill texts (`harness/skills/*.md`, system prompts)
  are product content and are written in Chinese on purpose.
- Tests and fixtures that assert Chinese behaviour stay as they are.

## Comments

Comments explain **why**, not what.

- Short: one or two lines when possible. If the code already says it, delete
  the comment.
- Keep the decision and the constraint: what broke before, what must keep being
  true, what a future editor would get wrong without the note.
- No narration of history or first attempts (“we first tried X, then…”).
- Remove comments that went stale with the code.
- Never leave Chinese — or any non-English text — in comments.

## Before you finish

- Run what covers your change: `node scripts/check-channels.mjs`,
  `node scripts/check-localization.mjs`, `node scripts/check-skills.mjs`;
  backend tests (`node --test --test-concurrency=1 harness/test/*.test.mjs`);
  Dart (`./scripts/flutterw analyze`, `./scripts/flutterw test`); and after a
  build, `./scripts/check-build.sh`.
- Report which commands you ran and what they printed.
- Do not commit or push unless the task asks for it.
