import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/space_schedule.dart';

/// Space-linked scheduled tasks in plain words.
///
/// Minutes like 1440 aren't readable; combine period and due time.
/// The space page answers when it will update itself.

void main() {
  // Fixed local time so the test doesn't vary by run time.
  final at9 = DateTime(2026, 12, 11, 9, 0);

  test('每天 9 点说成「每天 09:00」', () {
    expect(repeatScheduleLabel(1440, at9), '每天 09:00');
  });

  test('不出头的分钟补零', () {
    expect(repeatScheduleLabel(1440, DateTime(2026, 12, 11, 9, 5)), '每天 09:05');
  });

  test('每周带上星期几', () {
    // 2026-12-11 is a Friday.
    expect(repeatScheduleLabel(10080, at9), '每周五 09:00');
  });

  test('整小时说成几小时一次', () {
    expect(repeatScheduleLabel(120, at9), '每 2 小时');
    expect(repeatScheduleLabel(60, at9), '每 1 小时');
  });

  test('不是整小时的照实说分钟', () {
    expect(repeatScheduleLabel(45, at9), '每 45 分钟');
    expect(repeatScheduleLabel(90, at9), '每 90 分钟');
  });

  test('只跑一次的说清是哪天', () {
    expect(repeatScheduleLabel(null, DateTime(2026, 12, 25, 14, 30)), '12/25 14:30 执行一次');
  });

  test('没有到点时间就如实说不知道，不猜', () {
    expect(repeatScheduleLabel(1440, null), '时间未知');
    expect(repeatScheduleLabel(null, null), '时间未知');
  });

  test('零或负数不崩，按分钟照实说', () {
    // Shouldn't happen, but if it does it must not throw and take the UI down.
    expect(repeatScheduleLabel(0, at9), isNotEmpty);
    expect(repeatScheduleLabel(-5, at9), isNotEmpty);
  });
}
