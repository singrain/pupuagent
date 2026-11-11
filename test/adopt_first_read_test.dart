import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/agent/history_merge.dart';

/// 开屏时 `_thread` 还是空的：这一读要负责把整段历史装上。
/// 以前它把空列表当「手上已有的内容」，于是只补回了卡片和表情，
/// 普通对话一条也没进来——屏幕上就只剩下一叠旧卡。
void main() {
  test('a first read with nothing local installs the whole history', () {
    final stored = [
      const CompanionMessage('user', '第一句', id: 'm1'),
      const CompanionMessage('assistant', '第一句的回答', id: 'm2'),
      const CompanionMessage(
        'assistant',
        '挑一个',
        id: 'm3',
        choice: CompanionChoice(
          options: [
            CompanionChoiceOption(id: 'A', label: '甲'),
            CompanionChoiceOption(id: 'B', label: '乙'),
          ],
        ),
      ),
      const CompanionMessage('user', '我选甲', id: 'm4'),
      const CompanionMessage('assistant', '收到', id: 'm5'),
    ];

    final result = adoptStoredImages(const [], stored);

    expect(
      result.map((m) => m.text).toList(),
      ['第一句', '第一句的回答', '挑一个', '我选甲', '收到'],
      reason: 'an empty thread must adopt everything, in stored order',
    );
  });

  test('an empty thread with cards still keeps the replies around them', () {
    final stored = [
      const CompanionMessage('assistant', '旧卡片', id: 'c1',
          choice: CompanionChoice(
            options: [CompanionChoiceOption(id: 'A', label: '甲')],
          )),
      const CompanionMessage('assistant', '卡片后面的回复', id: 'c2'),
      const CompanionMessage('assistant', '再见', id: 'c3'),
    ];

    final result = adoptStoredImages(const [], stored);

    expect(result.length, 3);
    expect(result.last.text, '再见');
  });
}
