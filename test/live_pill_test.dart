import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/ui/pupu_ui.dart';
import 'package:pupu/widgets/live_pill.dart';

Widget _host({required bool active, required VoidCallback onPressed}) =>
    MaterialApp(
      theme: PupuTheme.light(),
      home: Scaffold(
        body: Center(
          child: LivePill(
            active: active,
            tooltip: '实时协助（Live）',
            onPressed: onPressed,
          ),
        ),
      ),
    );

void main() {
  testWidgets('LivePill shows the waveform mark and Live label', (
    tester,
  ) async {
    await tester.pumpWidget(_host(active: true, onPressed: () {}));
    expect(find.text('Live'), findsOneWidget);
    expect(find.byType(LiveWaveIcon), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('LivePill uses the accent outline when active only', (
    tester,
  ) async {
    Color borderOf(WidgetTester tester) {
      final container = tester.widget<AnimatedContainer>(
        find.descendant(
          of: find.byType(LivePill),
          matching: find.byType(AnimatedContainer),
        ),
      );
      final decoration = container.decoration as BoxDecoration;
      return decoration.border!.top.color;
    }

    BuildContext contextOf(WidgetTester tester) =>
        tester.element(find.byType(LivePill));

    await tester.pumpWidget(_host(active: true, onPressed: () {}));
    expect(borderOf(tester), PupuColors.of(contextOf(tester)).accent);
    await tester.pumpWidget(_host(active: false, onPressed: () {}));
    expect(borderOf(tester), PupuColors.of(contextOf(tester)).border);
  });

  testWidgets('LivePill calls onPressed when tapped', (tester) async {
    var taps = 0;
    await tester.pumpWidget(_host(active: false, onPressed: () => taps += 1));
    await tester.tap(find.byType(LivePill));
    expect(taps, 1);
  });
}
