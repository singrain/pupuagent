import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';
import 'package:pupu/ui/pupu_ui.dart';
import 'package:pupu/widgets/ability_center.dart';

class AbilityFake extends PreviewHarness {
  int revision = 0, writes = 0, turns = 0, cancels = 0;
  bool enabled = true, rejectBusy = false, background = false;
  List<Map<String, dynamic>> extraItems = [];
  @override
  bool get backgroundBusy => background;
  @override
  List<String> get suggestions => ['我的能力'];
  @override
  Future<Map<String, dynamic>> abilityControl({
    String action = 'list',
    String? id,
    bool? enabled,
    int? revision,
    bool confirmImpact = false,
  }) async {
    if (action == 'set') {
      if (rejectBusy) throw StateError('ABILITY_BUSY');
      writes++;
      this.enabled = enabled!;
      this.revision++;
    }
    return {
      'revision': this.revision,
      'items': [
        {
          'id': 'commands',
          'title': '命令与代码',
          'description': '执行授权范围内的命令',
          'enabled': this.enabled,
          'status': this.enabled ? '已开启' : '已关闭',
          'source': 'Pupu 内置',
          'impact': '关闭后不执行命令，已有授权保留。',
        },
        ...extraItems,
      ],
    };
  }

  @override
  Future<CompanionReply> respond(String text) async {
    turns++;
    return super.respond(text);
  }

  @override
  Future<void> cancel() async {
    cancels++;
  }
}

void main() {
  for (final width in [340.0, 900.0]) {
    testWidgets(
      'ability switches confirm, persist only accepted changes, and explain busy at $width',
      (tester) async {
        tester.view.physicalSize = Size(width, 850);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final h = AbilityFake();
        await tester.pumpWidget(
          MaterialApp(
            theme: PupuTheme.light(),
            home: Scaffold(body: AbilityCenter(harness: h)),
          ),
        );
        await tester.pumpAndSettle();
        final toggle = find.byType(Switch).first;
        expect(tester.widget<Switch>(toggle).value, true);
        await tester.tap(toggle);
        await tester.pumpAndSettle();
        await tester.tap(find.text('保留开启'));
        await tester.pumpAndSettle();
        expect(h.writes, 0);
        await tester.tap(toggle);
        await tester.pumpAndSettle();
        await tester.tap(find.text('关闭能力'));
        await tester.pumpAndSettle();
        expect(h.writes, 1);
        expect(tester.widget<Switch>(toggle).value, false);
        h.rejectBusy = true;
        await tester.tap(toggle);
        await tester.pumpAndSettle();
        expect(find.textContaining('Pupu 正在做任务'), findsOneWidget);
        expect(tester.widget<Switch>(toggle).value, false);
        expect(tester.takeException(), isNull);
      },
    );
  }
  testWidgets('installed external abilities stay in the top group, not 更多能力', (tester) async {
    tester.view.physicalSize = const Size(900, 850);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final h = AbilityFake();
    h.extraItems = [
      {
        'id': 'mcp:newsnow',
        'title': 'NewsNow 新闻',
        'description': '本地 MCP：/usr/bin/env',
        'enabled': true,
        'status': '已连接 · 1 个工具',
        'source': 'MCP',
        'removable': true,
        'impact': '关闭后停止向模型提供这些工具；连接配置会保留，可以再打开。',
      },
    ];
    await tester.pumpWidget(
      MaterialApp(
        theme: PupuTheme.light(),
        home: Scaffold(body: AbilityCenter(harness: h)),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('你安装的能力'), findsOneWidget);
    expect(find.byKey(const ValueKey('ability-row-mcp:newsnow')), findsOneWidget);
    expect(find.text('更多能力'), findsNothing);
    expect(find.text('NewsNow 新闻'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets(
    'my abilities opens real center and returns to draft without a model call or cancel',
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
      final h = AbilityFake();
      await tester.pumpWidget(PupuApp(harness: h));
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      await tester.enterText(find.byType(TextField), '保留能力页前的草稿');
      h.background = true;
      h.onActivity?.call();
      await tester.pump();
      await tester.tap(find.text('我的能力'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.byType(AbilityCenter), findsOneWidget);
      await tester.tap(find.byTooltip('返回聊天'));
      await tester.pump();
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        '保留能力页前的草稿',
      );
      expect(h.turns, 0);
      expect(h.cancels, 0);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
}
