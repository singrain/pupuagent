import '../l10n/pupu_localizations.dart';

/// A human-readable repeat period.
///
/// Tasks store repeatMinutes (1440 = daily, 10080 = weekly); every 1440 minutes tells
/// nobody anything. The space UI answers when it will update itself, so combine
/// repeat and due time: every day 09:00.
///
/// Only a few common buckets: daily, weekly, hourly, else raw minutes. No generic
/// every-N-days conversion: the user wants how often, not fractions of days.
String _two(int value) => value < 10 ? '0$value' : '$value';

const _weekdays = ['一', '二', '三', '四', '五', '六', '日'];

/// Describe repeat + due time in one readable sentence.
///
/// Null repeatMinutes means once — say when.
/// dueAt gives the time and weekday; null means say so, don't guess.
String repeatScheduleLabel(int? repeatMinutes, DateTime? dueAt) {
  if (dueAt == null) return tr('时间未知');
  final local = dueAt.toLocal();
  final clock = '${_two(local.hour)}:${_two(local.minute)}';

  if (repeatMinutes == null) {
    return tr('{0} 执行一次', ['${local.month}/${local.day} $clock']);
  }
  if (repeatMinutes == 1440) {
    return tr('每天 {0}', [clock]);
  }
  if (repeatMinutes == 10080) {
    // DateTime.weekday: 1 = Monday.
    final day = _weekdays[(local.weekday - 1).clamp(0, 6)];
    return tr('每周{0} {1}', [day, clock]);
  }
  if (repeatMinutes > 0 && repeatMinutes % 60 == 0) {
    return tr('每 {0} 小时', ['${repeatMinutes ~/ 60}']);
  }
  return tr('每 {0} 分钟', ['$repeatMinutes']);
}
