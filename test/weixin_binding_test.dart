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
}
