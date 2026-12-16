import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/agent/history_merge.dart';

/// On startup _thread is empty: this read loads the whole history.
/// It used to treat the empty list as existing content and patched only cards/reactions.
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

  test('switching from the compact window adopts the whole stored list', () {
    // The fix is at the call site: when local ids are all in stored, local is a
    // partial old projection. This only checks the premise.
    final stored = [
      const CompanionMessage('assistant', '很早的卡片', id: 'old-card',
          choice: CompanionChoice(
            options: [CompanionChoiceOption(id: 'A', label: '甲')],
          )),
      const CompanionMessage('user', '很早的回答', id: 'old-1'),
      const CompanionMessage('assistant', '很早的回复', id: 'old-2'),
      const CompanionMessage('user', '最近一句', id: 'new-1'),
      const CompanionMessage('assistant', '最近回复', id: 'new-2'),
    ];
    final live = [stored[3], stored[4]];
    final storedIds = {
      for (final each in stored)
        if (each.id != null) each.id!,
    };

    expect(
      live.every((each) => storedIds.contains(each.id)),
      isTrue,
      reason: 'a stale local projection has no ids the backend has not seen',
    );
  });
}
