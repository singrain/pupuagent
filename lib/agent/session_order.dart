import 'companion_harness.dart';

/// 侧栏顺序：置顶 → 默认会话 → 项目 → 其他对话。
///
/// 置顶排在最前面，这是它唯一的作用；组内必须保持后端给的顺序（最近钉的在前、
/// 最近改过的在前），所以只分级、不排序——`sort` 不稳定，会把组内顺序打乱。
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
