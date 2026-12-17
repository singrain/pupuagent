import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/ui/pupu_ui.dart';
import 'package:pupu/widgets/live_panel.dart';

Widget _host({
  String phase = 'listening',
  String say = '',
  List<LiveLine> lines = const [],
  Map<String, dynamic>? confirm,
  required ValueChanged<String> onSend,
  required ValueChanged<bool> onConfirm,
  VoidCallback? onInterrupt,
  VoidCallback? onStop,
}) => MaterialApp(
  theme: PupuTheme.light(),
  home: Scaffold(
    body: LivePanel(
      phase: phase,
      task: '帮我看一下设置在哪',
      say: say,
      action: '',
      lines: lines,
      confirm: confirm,
      notice: '',
      listening: true,
      speechLanguage: 'auto',
      onCycleLanguage: () {},
      onSend: onSend,
      onInterrupt: onInterrupt ?? () {},
      onStop: onStop ?? () {},
      onConfirm: onConfirm,
    ),
  ),
);

void main() {
  testWidgets('Live panel shows the phase, spoken line and transcript', (
    tester,
  ) async {
    await tester.pumpWidget(
      _host(
        phase: 'thinking',
        say: '我看到设置按钮在右上角',
        lines: const [
          LiveLine('user', '设置在哪'),
          LiveLine('assistant', '我看到设置按钮在右上角'),
          LiveLine('action', 'point(100,200)'),
        ],
        onSend: (_) {},
        onConfirm: (_) {},
      ),
    );
    expect(find.text('正在思考'), findsOneWidget);
    expect(find.text('我看到设置按钮在右上角'), findsWidgets);
    expect(find.text('设置在哪'), findsOneWidget);
    expect(find.text('point(100,200)'), findsOneWidget);
    expect(find.text('Live'), findsOneWidget);
    // Entering Live expanded the window; the panel must not overflow.
    expect(tester.takeException(), isNull);
  });

  testWidgets('typing a request sends it and clears the field', (tester) async {
    String? sent;
    await tester.pumpWidget(
      _host(onSend: (value) => sent = value, onConfirm: (_) {}),
    );
    await tester.enterText(find.byType(TextField), '点右上角的设置');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    expect(sent, '点右上角的设置');
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, '');
  });

  testWidgets('confirm bar allows or declines a sensitive step', (
    tester,
  ) async {
    final answers = <bool>[];
    await tester.pumpWidget(
      _host(
        confirm: const {
          'id': 'c1',
          'title': '要发送吗？',
          'detail': '按下 cmd+return 可能会把内容发送出去。',
        },
        onSend: (_) {},
        onConfirm: answers.add,
      ),
    );
    expect(find.text('要发送吗？'), findsOneWidget);
    await tester.tap(find.text('允许'));
    await tester.tap(find.text('拒绝'));
    expect(answers, [true, false]);
  });

  testWidgets('interrupt and exit buttons invoke their handlers', (
    tester,
  ) async {
    var interrupted = 0;
    var stopped = 0;
    await tester.pumpWidget(
      _host(
        onSend: (_) {},
        onConfirm: (_) {},
        onInterrupt: () => interrupted += 1,
        onStop: () => stopped += 1,
      ),
    );
    await tester.tap(find.text('打断'));
    await tester.tap(find.byTooltip('退出 Live'));
    expect(interrupted, 1);
    expect(stopped, 1);
  });
}
