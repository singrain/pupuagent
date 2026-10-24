# Ability Center

The Ability Center is the single user-facing home for what Pupu can do. Users
see purposes, switches, availability and permission management, rather than
separate categories for tools, skills, MCP servers or plugins.

## First release

The existing seven abilities default to enabled when no saved preference exists:
memory, files/projects, commands/code, web/search, desktop/browser, Codex
collaboration and scheduling. Chat, persona and the task-state protocol remain
core services. Remote access is a connection setting within the center, not an
agent tool; enabling abilities never starts remote access or pairs a device.
Existing remote-access preferences remain unchanged.

Both the chat's "My abilities" shortcut and Settings open the same Flutter
page. It uses the existing Pupu design tokens and rounded interaction states.
The paired web client consumes the same catalog and saved switches. The page
can be browsed during work; navigating back does not send, cancel or clear a
conversation or its draft.

## Runtime contract

`harness/ability-center.mjs` owns the registry: stable ID, title, description,
tool membership, management destination and user-visible impact. The engine
filters its effective tools through this registry before creating a model
session. Tool documentation and capability discovery derive from that effective
list. Wrapped execution also checks the switch, so a retained tool reference
cannot bypass a disabled ability.

These are feature controls, not independent security boundaries. Disabling file
tools does not revoke a command's existing filesystem permissions; disabling
web search does not remove the network from an explicitly authorized command.
Permissions and macOS privacy approvals remain separate and revocable.

Automatic memory recall is also stopped when memory is disabled. Previously
saved records are retained and users can still inspect, correct or forget them
in memory management. Facts already present in chat history are not erased.
Scheduling pauses due-task dispatch without deleting jobs. Re-enabling checks
overdue jobs using the existing scheduling rules. Disabling Codex collaboration
pauses new queued delegations and incoming collaboration turns; already sent
messages or independently running Codex tasks cannot be recalled.

Changes are refused while an agent run, scheduled execution, or independent
Codex delegation is active. This avoids silently replacing a task's tool set.
The user confirms the effect before disabling an ability. Revision checks and
serialized atomic writes prevent two clients from overwriting each other.
`abilities.json` contains only switch state; credentials and authorization grants
remain in their existing stores. Unknown saved IDs are retained for forward
compatibility, but cannot be set by clients until registered.

The desktop transport uses `ability_control` with `abilityId` separate from the
RPC request `id`. The web route `/api/abilities` requires pairing, strict origin
validation and CSRF, like other mutations. Neither models nor retrieved content
can create or widen an ability switch or permission grant.

## Extending the registry

A future skill, MCP or plugin adapter must register a stable ability ID and
explicit tool membership in the same registry, publish its title, purpose,
source, prerequisites, impact and management action, then supply tools through
the existing engine assembly. Do not create a second user-facing registry or
send a static parallel capability list to the model. New adapters should have
an explicit installation/enable policy rather than inheriting the default-on
migration policy for the existing built-ins.

This release does not install, download or execute third-party plugins, and does
not yet provide plugin distribution, dynamic loading or a marketplace. Those
can be added behind the same product surface without changing its vocabulary.
