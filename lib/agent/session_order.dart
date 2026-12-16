import 'companion_harness.dart';

/// Sidebar order: pinned -> default -> projects -> other chats.
///
/// Pinned first is its only job; within groups keep the backend order
/// (recently pinned/edited first), so bucket only — `sort` is unstable.
List<CompanionSession> orderSessions(List<CompanionSession> sessions) {
  int rankOf(CompanionSession session) => session.pinned
      ? 0
      : (session.isDefault
            ? 1
            : (session.kind == 'project' ? 2 : 3));
  return [
    for (final wanted in [0, 1, 2, 3])
      ...sessions.where((session) => rankOf(session) == wanted),
  ];
}
