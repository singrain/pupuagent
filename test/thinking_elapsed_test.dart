import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/widgets/thinking_indicator.dart';

/// 转圈转到一分钟以后要报时长，之前不要。
///
/// 刚等几秒就跳出一个「0:03」只会显得焦躁；而真的跑了几分钟还只有三个点在跳，
/// 用户会以为卡死了。分界线就在一分钟。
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

    expect(find.textContaining('让我想一下'), findsOneWidget);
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

    // 重建一次不能把计时重置回去——那才是真的看起来像卡住了。
    await tester.pumpWidget(host(ThinkingIndicator(since: started)));
    await tester.pump();

    expect(find.text('4:00'), findsOneWidget);
    expect(find.text('0:00'), findsNothing);
  });
}
