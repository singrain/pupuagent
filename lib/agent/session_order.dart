import 'companion_harness.dart';

/// 侧栏顺序：默认会话 → 项目 → 其他对话。
///
/// 项目是「有名字的长期工作地」，混在一堆随手开的对话里就找不到了；但组内必须保持后端
/// 给的顺序（最近改过的在前），所以只分级、不排序——`sort` 不稳定，会把组内顺序打乱。
List<CompanionSession> orderSessions(List<CompanionSession> sessions) {
  int rankOf(CompanionSession session) =>
      session.isDefault ? 0 : (session.kind == 'project' ? 1 : 2);
  return [
    for (final wanted in [0, 1, 2])
      ...sessions.where((session) => rankOf(session) == wanted),
  ];
}
