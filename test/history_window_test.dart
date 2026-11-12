import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';

/// 一窗历史的判断逻辑。
///
/// 这里不经过窗口：大窗在 widget 测试里进不去（已知的坑），所以「还有没有更早的」
/// 这件事做成纯数据判断，能直接测。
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
