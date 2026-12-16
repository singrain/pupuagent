import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';

/// The one-window history logic.
///
/// No window here (big windows don't open in widget tests), so any-earlier is
/// pure data and testable.
void main() {
  group('CompanionHistoryPage', () {
    test('条数比总数少就说明前面还有一段', () {
      final page = CompanionHistoryPage(
        messages: [CompanionMessage('user', '最近一条')],
        total: 12,
      );
      expect(page.hasEarlier, isTrue);
    });

    test('刚好取全了就不再提示更早', () {
      final page = CompanionHistoryPage(
        messages: [
          CompanionMessage('user', 'a'),
          CompanionMessage('assistant', 'b'),
        ],
        total: 2,
      );
      expect(page.hasEarlier, isFalse);
    });

    test('空会话不假装有历史', () {
      const page = CompanionHistoryPage(messages: [], total: 0);
      expect(page.hasEarlier, isFalse);
    });
  });
}
