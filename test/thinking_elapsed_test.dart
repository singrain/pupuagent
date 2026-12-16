import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/widgets/thinking_indicator.dart';

/// Show elapsed after one minute, not before.
///
/// 0:03 at a few seconds looks anxious; minutes with three dots looks stuck.
void main() {
  Widget host(Widget child) => MaterialApp(
    home: Scaffold(body: Center(child: child)),
  );

  testWidgets('under a minute it is just the dots', (tester) async {
    await tester.pumpWidget(
      host(
        ThinkingIndicator(
          since: DateTime.now().subtract(const Duration(seconds: 20)),
        ),
      ),
    );
    await tester.pump();

    expect(find.text('工作中'), findsOneWidget);
    expect(find.text('0:20'), findsNothing,
        reason: '刚等一会儿就报数字，像在催');
  });

  testWidgets('past a minute the elapsed time shows', (tester) async {
    await tester.pumpWidget(
      host(
        ThinkingIndicator(
          since: DateTime.now().subtract(const Duration(seconds: 95)),
        ),
      ),
    );
    await tester.pump();

    expect(find.text('1:35'), findsOneWidget,
        reason: '过了一分钟要让人看见它确实在走');
  });

  testWidgets('the clock counts from the turn, not from the rebuild', (tester) async {
    final started = DateTime.now().subtract(const Duration(minutes: 4));
    await tester.pumpWidget(host(ThinkingIndicator(since: started)));
    await tester.pump();

    expect(find.text('4:00'), findsOneWidget);

    // A rebuild must not reset the clock — that is what looks stuck.
    await tester.pumpWidget(host(ThinkingIndicator(since: started)));
    await tester.pump();

    expect(find.text('4:00'), findsOneWidget);
    expect(find.text('0:00'), findsNothing);
  });
}
