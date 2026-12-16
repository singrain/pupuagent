import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/widgets/choice_card.dart';

CompanionChoice _choice() => const CompanionChoice(
  options: [
    CompanionChoiceOption(id: 'A', label: '按方案 A 做', hint: '改动小，重跑一遍构建'),
    CompanionChoiceOption(id: 'B', label: '按方案 B 做'),
    CompanionChoiceOption(id: 'C', label: '先别动'),
  ],
);

Widget _host(Widget child) =>
    MaterialApp(home: Scaffold(body: Center(child: child)));

void main() {
  testWidgets('renders every option with its hint', (tester) async {
    await tester.pumpWidget(_host(ChoiceCard(choice: _choice(), onSelect: (_) {})));

    expect(find.text('按方案 A 做'), findsOneWidget);
    expect(find.text('按方案 B 做'), findsOneWidget);
    expect(find.text('先别动'), findsOneWidget);
    expect(find.text('A'), findsOneWidget);
    expect(find.text('改动小，重跑一遍构建'), findsOneWidget);
    // Free typing always stays: cards are a convenience, not the only entry.
    expect(find.text('也可以直接打字，不用管这些选项'), findsOneWidget);
  });

  testWidgets('a tap reports the picked option', (tester) async {
    CompanionChoiceOption? picked;
    await tester.pumpWidget(
      _host(ChoiceCard(choice: _choice(), onSelect: (option) => picked = option)),
    );

    await tester.tap(find.text('按方案 B 做'));
    await tester.pumpAndSettle();

    expect(picked?.id, 'B');
    expect(picked?.label, '按方案 B 做');
  });

  testWidgets('a resolved card is read only', (tester) async {
    var taps = 0;
    await tester.pumpWidget(
      _host(
        ChoiceCard(
          choice: _choice(),
          onSelect: (_) => taps++,
          resolvedLabel: '按方案 B 做',
        ),
      ),
    );

    // After choosing, no "you can type" hint — that belongs to a live card.
    expect(find.text('也可以直接打字，不用管这些选项'), findsNothing);
    expect(find.text('这张卡当时没用上'), findsNothing);

    await tester.tap(find.text('按方案 A 做'));
    await tester.pumpAndSettle();
    expect(taps, 0);
  });

  testWidgets('a skipped card says so without inventing a pick', (tester) async {
    await tester.pumpWidget(
      _host(ChoiceCard(choice: _choice(), onSelect: (_) {}, resolvedLabel: '')),
    );

    expect(find.text('这张卡当时没用上'), findsOneWidget);
    expect(find.text('也可以直接打字，不用管这些选项'), findsNothing);
  });

  testWidgets('a disabled card ignores taps', (tester) async {
    var taps = 0;
    await tester.pumpWidget(
      _host(ChoiceCard(choice: _choice(), onSelect: (_) => taps++, disabled: true)),
    );

    await tester.tap(find.text('按方案 A 做'));
    await tester.pumpAndSettle();
    expect(taps, 0);
  });

  // The mini window shows the latest turn only, so it picks only the last card.
  group('pendingChoice', () {
    CompanionMessage card(String id) => CompanionMessage(
      'assistant',
      '选一个',
      id: id,
      choice: _choice(),
    );

    test('picks the newest unanswered card', () {
      final thread = [
        const CompanionMessage('user', '干活吧'),
        card('c1'),
        const CompanionMessage('assistant', '好了'),
      ];
      expect(
        pendingChoice(thread, answered: (_) => false)?.id,
        'c1',
      );
    });

    test('says nothing once that card has been answered', () {
      final thread = [card('c1')];
      expect(pendingChoice(thread, answered: (id) => id == 'c1'), isNull);
    });

    test('stops at the newest card instead of walking back to an old one', () {
      final thread = [card('c1'), card('c2')];
      expect(pendingChoice(thread, answered: (id) => id == 'c2'), isNull);
    });

    test('a thread without cards has nothing to show', () {
      expect(
        pendingChoice([const CompanionMessage('user', '随便说说')], answered: (_) => false),
        isNull,
      );
    });
  });
}
