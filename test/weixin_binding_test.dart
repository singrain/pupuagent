import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/widgets/weixin_binding.dart';

const qr = {
  'ticket': 'local-ticket',
  'image': 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
};

Widget panel(WeixinAction action, {bool configured = false}) => MaterialApp(
  home: Scaffold(
    body: SizedBox(
      width: 310,
      child: WeixinBinding(
        status: {
          'channels': [
            {
              'channelId': 'weixin',
              'configured': configured,
              'enabled': configured,
              'status': configured ? 'online' : 'disabled',
            },
          ],
        },
        action: action,
      ),
    ),
  ),
);

void main() {
  testWidgets(
    'Weixin scan asks for digits, keeps leading zero and closes on confirmation',
    (tester) async {
      final calls = <String>[];
      await tester.pumpWidget(
        panel((action, {ticket, verification}) async {
          calls.add(action);
          if (action == 'qr') return qr;
          expect(ticket, 'local-ticket');
          if (verification == null) return {'status': 'need_verifycode'};
          expect(verification, '0123');
          return {'status': 'ok'};
        }),
      );
      await tester.tap(find.text('微信扫码连接'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), '01a23');
      await tester.tap(find.text('继续'));
      await tester.pumpAndSettle();
      expect(find.byType(AlertDialog), findsNothing);
      expect(calls, ['qr', 'poll', 'poll']);
    },
  );
  testWidgets('closing the QR cancels polling and ignores a late reply', (
    tester,
  ) async {
    final poll = Completer<Map<String, dynamic>>();
    final calls = <String>[];
    await tester.pumpWidget(
      panel((action, {ticket, verification}) async {
        calls.add(action);
        if (action == 'qr') return qr;
        if (action == 'poll') return poll.future;
        return {};
      }),
    );
    await tester.tap(find.text('微信扫码连接'));
    await tester.pumpAndSettle();
    expect(find.byType(Image), findsOneWidget);
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    poll.complete({'status': 'ok'});
    await tester.pumpAndSettle();
    expect(calls, ['qr', 'poll', 'cancel']);
    expect(find.text('微信扫码连接'), findsOneWidget);
  });
  testWidgets('forgetting needs confirmation', (tester) async {
    final calls = <String>[];
    await tester.pumpWidget(
      panel((action, {ticket, verification}) async {
        calls.add(action);
        return {};
      }, configured: true),
    );
    await tester.tap(find.text('忘记'));
    await tester.pumpAndSettle();
    expect(calls, isEmpty);
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    expect(calls, isEmpty);
    await tester.tap(find.text('断开'));
    await tester.pumpAndSettle();
    expect(calls, ['disconnect']);
  });
  // 头部那行的状态文字以前包着 Flexible，和后面的 Spacer 平分了剩余宽度，刷新按钮被挤
  // 到中间（企业微信那行正常贴右）。这条断言把它钉在行尾。
  testWidgets('refresh sits at the far right of the header row', (tester) async {
    await tester.pumpWidget(
      panel((action, {ticket, verification}) async {
        return {};
      }),
    );
    final button = find.byTooltip('刷新');
    expect(button, findsOneWidget);
    final row = find.ancestor(of: button, matching: find.byType(Row)).first;
    // 按钮自身有一圈内边距，比行尾少几个像素；被平分时它会退到半行附近。
    expect(tester.getRect(button).right, greaterThan(tester.getRect(row).right - 16));
  });
}
