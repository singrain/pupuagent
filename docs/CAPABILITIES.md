# Capability declarations and tool usage

Tool names, descriptions and parameter schemas were already passed to the model through PI, but the hand-written "my abilities" copy and the runtimeInfo default tool list fell behind. Now execution, the model capability catalog and "my abilities" share the actual registrations from PiEngine.collectTools.

## What the model receives

1. Per-turn exact tool definitions: name, purpose, parameter schema, filtered by chat/scheduled/collab/probe mode.
2. Short selection guide: weather/search/web, project files/commands, desktop sub-tool discovery, Codex delegation/old notify, scheduled task entry differences. Only entries actually offered that turn.
3. capability_help read-only query: no args lists names and brief purposes; tool returns full docs, current schema and optional usage flow/examples; query searches. It cannot expose hidden tools, read windows, start dependencies or request system permissions.
4. Capability revision: derived from definitions/schema/usage plus mode, folder, model image support. Adding/removing tools, schema or grant changes refresh it; resumed sessions and post-compaction use the current authoritative system content, not old memory.

"Wired / offered this turn" is separate from "system-granted / dependency installed / network available / actually done". Capability queries don't probe network or permissions; unknowns wait for a real call, and a failure must not be summed up as permanently incapable.

Desktop sub-tools are still discovered on demand with desktop_tools; 60 schemas are not stuffed into every system prompt. Complex actions read the matching schema and flow first. Catalog help calls don't count as progress and are not recorded as side-effect operations in scheduled tasks.

## Adding capabilities later

- Register the real tool in the owning module's tools(), with clear name, description, parameters. tools() must only build definitions — no network, process, action or permission request while building the catalog.
- collectTools is the one entry for model registration and capability display; new modules plug in once, no separate tool name list for "my abilities" or system. New tools in existing modules enter the catalog automatically; unknown categories appear under other tools with their real tags.
- Simple tools only need description/schema. Complex tools add usage next to the tool object: when, workflow, examples. Examples show argument shapes; real calls must substitute authorized dir/ID/time/content — not execution authorization.
- validateCapabilityExamples schema-checks all module examples. Changing a schema without syncing examples fails tests. A bad optional example at runtime is omitted and flagged, not blocking the whole chat; real tool validation is unchanged.
- When changing mode filters check all four catalogs: normal, scheduled, collab and probe; docs queries don't widen permissions. Hidden means "not offered this turn", never "never wired".
- Adding features needs no copy-pasted capability text; real dependency/permission/login gates stay at each tool's execution end, never replaced by prompt text.

## Verification

capability-catalog.test covers add/remove auto-discovery, grant changes, schema help, bad examples, side-effect-free queries, same-source abilities and mode filters; capability-request.test uses real PI + local fake model in one old session: add tool → query docs → call once correctly → remove tool → not declared in the current catalog. Old file, task and collab regressions remain.

This reduces tool discovery mistakes and capability misjudgements, but cannot guarantee every underlying model picks tools right forever. Real model success rates need separate evaluation on representative tasks; simulated regressions are not quantitative proof of real model improvement.

References: [OpenAI tool definitions](https://developers.openai.com/api/docs/guides/function-calling), [Anthropic tool definitions](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools).
