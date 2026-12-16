import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/choice_lifecycle.dart';
import 'package:pupu/agent/companion_harness.dart';

CompanionChoice _choice() => const CompanionChoice(
  options: [CompanionChoiceOption(id: 'A', label: '按方案 A 做')],
);

CompanionMessage _card(String id) =>
    CompanionMessage('assistant', '选一个', id: id, choice: _choice());

void main() {
  group('staleChoiceIds', () {
    test('一张卡在它自己那一轮里还能回答', () {
      final thread = [const CompanionMessage('user', '干活吧'), _card('c1')];
      expect(staleChoiceIds(thread), isEmpty);
    });

    test('用户又发了话，前面那张就翻篇了', () {
      final thread = [
        const CompanionMessage('user', '干活吧'),
        _card('c1'),
        const CompanionMessage('assistant', '好了'),
        const CompanionMessage('user', '设置模型'),
        const CompanionMessage('assistant', '我们来连接一个大脑吧。'),
      ];
      expect(staleChoiceIds(thread), {'c1'});
    });

    test('重启后读回的历史里，旧卡不会重新变得可点', () {
      // answered is memory-only, gone on restart; position decides: old cards are all past.
      final thread = [
        const CompanionMessage('user', '第一件事'),
        _card('old'),
        const CompanionMessage('assistant', '好的'),
        const CompanionMessage('user', '第二件事'),
        _card('newer'),
        const CompanionMessage('assistant', '也在做'),
        const CompanionMessage('user', '第三件事'),
        _card('latest'),
      ];
      expect(staleChoiceIds(thread), {'old', 'newer'});
    });

    test('最新那轮里的卡都留着，包括被追问隔开的那张', () {
      final thread = [
        const CompanionMessage('user', '帮我看看'),
        _card('ask'),
        const CompanionMessage('assistant', '顺便还有一件事'),
      ];
      expect(staleChoiceIds(thread), isEmpty);
    });

    test('没有用户消息时没有可翻篇的卡', () {
      expect(staleChoiceIds([_card('c1')]), isEmpty);
      expect(staleChoiceIds(const []), isEmpty);
    });

    test('没有 id 的卡不会被记进已答', () {
      final thread = [
        const CompanionMessage('user', '第一件事'),
        CompanionMessage('assistant', '选一个', choice: _choice()),
        const CompanionMessage('user', '换个说法'),
      ];
      expect(staleChoiceIds(thread), isEmpty);
    });
  });
}
