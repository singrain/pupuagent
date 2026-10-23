import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/services.dart';
import 'package:pupu/main.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/ui/pupu_ui.dart';
import 'package:pupu/widgets/memory_page.dart';

class MemoryHarness extends PreviewHarness {
  @override
  List<String> get suggestions => ['查看记忆'];
  List<Map<String, dynamic>> items = [
    {
      'id': 'm1',
      'text': '喜欢蓝色',
      'scope': 'global',
      'revision': 1,
      'pinned': false,
      'source': null,
    },
  ];
  int turns = 0;
  int cancels = 0;
  @override
  Future<void> cancel() async {
    cancels++;
  }

  bool fail = false;
  bool pinLimit = false;
  Completer<List<Map<String, dynamic>>>? delayed;
  @override
  Future<CompanionReply> respond(String message) async {
    turns++;
    return super.respond(message);
  }

  @override
  Future<List<Map<String, dynamic>>> listMemories({String query = ''}) async {
    if (fail) throw StateError('fixture');
    if (delayed != null) return delayed!.future;
    return items
        .where((e) => (e['text'] as String).contains(query))
        .map((e) => Map<String, dynamic>.from(e))
        .toList();
  }

  @override
  Future<Map<String, dynamic>> memorySource(String id) async => {
    'available': false,
    'reason': '旧版记忆，来源未知',
  };
  @override
  Future<void> editMemory(
    String id,
    int revision,
    String action, {
    String? text,
    String? scope,
    bool? pinned,
  }) async {
    if (action == 'pin' && pinLimit) throw StateError('最多常驻 4 条记忆，请先取消一条常驻。');
    final item = items.firstWhere((e) => e['id'] == id);
    if (action == 'forget') {
      items.remove(item);
      return;
    }
    if (action == 'pin') item['pinned'] = pinned;
    if (action == 'update') {
      item['text'] = text;
      item['scope'] = scope;
    }
    item['revision'] = revision + 1;
  }
}

void main() {
  for (final width in [340.0, 900.0]) {
    testWidgets(
      'memory search, source, edit, pin and forget at width $width without model turns',
      (tester) async {
        tester.view.physicalSize = Size(width, 700);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final h = MemoryHarness();
        await tester.pumpWidget(
          MaterialApp(
            theme: PupuTheme.light(),
            home: Scaffold(body: MemoryPage(harness: h)),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.text('喜欢蓝色'), findsOneWidget);
        await tester.tap(find.text('来源'));
        await tester.pumpAndSettle();
        expect(find.text('旧版记忆，来源未知'), findsOneWidget);
        await tester.tap(find.text('关闭'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('修改'));
        await tester.pumpAndSettle();
        await tester.enterText(find.byType(TextField).at(1), '喜欢绿色');
        await tester.tap(find.text('保存'));
        await tester.pumpAndSettle();
        expect(find.text('喜欢绿色'), findsOneWidget);
        await tester.tap(find.text('设为常驻'));
        await tester.pumpAndSettle();
        expect(find.text('取消常驻'), findsOneWidget);
        await tester.enterText(find.byType(TextField), '不存在');
        await tester.pump(const Duration(milliseconds: 300));
        await tester.pumpAndSettle();
        expect(find.text('没有找到记忆。你可以说「记住……」。'), findsOneWidget);
        await tester.enterText(find.byType(TextField), '');
        await tester.pump(const Duration(milliseconds: 300));
        await tester.pumpAndSettle();
        await tester.tap(find.text('忘记'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('取消'));
        await tester.pumpAndSettle();
        expect(h.items.length, 1);
        await tester.tap(find.text('忘记'));
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(TextButton, '忘记').last);
        await tester.pumpAndSettle();
        expect(h.items, isEmpty);
        expect(h.turns, 0);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }
  testWidgets(
    'opening and closing the real memory page preserves the chat draft without sending or cancelling',
    (tester) async {
      tester.view.physicalSize = const Size(380, 524);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      const desktop = MethodChannel('pupu/desktop');
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, (_) async => null);
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(desktop, null),
      );
      final h = MemoryHarness();
      await tester.pumpWidget(PupuApp(harness: h));
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      await tester.enterText(find.byType(TextField), '保留草稿');
      await tester.tap(find.text('查看记忆'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.byKey(const ValueKey('memory-page')), findsOneWidget);
      expect(find.text('喜欢蓝色'), findsOneWidget);
      await tester.tap(find.byTooltip('返回聊天'));
      await tester.pump();
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        '保留草稿',
      );
      expect(h.turns, 0);
      expect(h.cancels, 0);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets(
    'review regression: search keeps content without flashing progress; empty edit cannot save',
    (tester) async {
      final h = MemoryHarness();
      await tester.pumpWidget(
        MaterialApp(
          theme: PupuTheme.light(),
          home: Scaffold(body: MemoryPage(harness: h)),
        ),
      );
      await tester.pumpAndSettle();
      h.delayed = Completer<List<Map<String, dynamic>>>();
      await tester.enterText(find.byType(TextField), '蓝');
      await tester.pump(const Duration(milliseconds: 300));
      expect(find.byType(LinearProgressIndicator), findsNothing);
      expect(find.text('喜欢蓝色'), findsOneWidget);
      h.delayed!.complete(h.items);
      await tester.pumpAndSettle();
      h.delayed = null;
      await tester.tap(find.text('修改'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).at(1), '   ');
      await tester.pump();
      expect(
        tester
            .widget<TextButton>(find.widgetWithText(TextButton, '保存'))
            .onPressed,
        isNull,
      );
      expect(h.items.single['text'], '喜欢蓝色');
      await tester.tap(find.text('取消'));
      await tester.pumpAndSettle();
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets(
    'R2 pin limit is explained and a refused pin never appears successful',
    (tester) async {
      final h = MemoryHarness()..pinLimit = true;
      await tester.pumpWidget(
        MaterialApp(
          theme: PupuTheme.light(),
          home: Scaffold(body: MemoryPage(harness: h)),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.textContaining('常驻最多 4 条'), findsOneWidget);
      await tester.tap(find.text('设为常驻'));
      await tester.pumpAndSettle();
      expect(find.textContaining('最多常驻 4 条记忆，请先取消一条常驻'), findsOneWidget);
      expect(find.text('取消常驻'), findsNothing);
      expect(h.items.single['pinned'], false);
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets('memory failure is visible and retry recovers', (tester) async {
    final h = MemoryHarness()..fail = true;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(body: MemoryPage(harness: h)),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('记忆暂时没读到，请重试。'), findsOneWidget);
    h.fail = false;
    await tester.tap(find.text('重试'));
    await tester.pumpAndSettle();
    expect(find.text('喜欢蓝色'), findsOneWidget);
  });
}
