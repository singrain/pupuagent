import '../l10n/pupu_localizations.dart';

/// 定时任务的重复周期，说成人话。
///
/// 任务里存的是 `repeatMinutes`（1440 = 每天，10080 = 每周），直接显示
/// 「每 1440 分钟」没人看得懂。空间界面上要回答的问题是「它什么时候会自己更新」，
/// 所以这里把周期和到点时间合起来说：「每天 09:00」。
///
/// 只做几个常见的分档：每天、每周、整小时、以及剩下的分钟数原样。刻意不写
/// 泛化的“每 N 天”换算——一个周期如果不是整天的，用户关心的是“多久一次”，
/// 而不是被换算成天以后的小数。
String _two(int value) => value < 10 ? '0$value' : '$value';

const _weekdays = ['一', '二', '三', '四', '五', '六', '日'];

/// 把「重复周期 + 到点时间」描述成一句能读的话。
///
/// [repeatMinutes] 为空表示只跑一次，那就说清是什么时候。
/// [dueAt] 用来定“几点”和“周几”。为空时如实说不知道，不猜。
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
    // DateTime.weekday: 1 = 周一。
    final day = _weekdays[(local.weekday - 1).clamp(0, 6)];
    return tr('每周{0} {1}', [day, clock]);
  }
  if (repeatMinutes > 0 && repeatMinutes % 60 == 0) {
    return tr('每 {0} 小时', ['${repeatMinutes ~/ 60}']);
  }
  return tr('每 {0} 分钟', ['$repeatMinutes']);
}
