import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';
import 'package:pupu/widgets/ability_center.dart';
import 'package:pupu/widgets/pupu_settings.dart';
import 'package:pupu/widgets/remote_settings.dart';

class NavigationHarness extends PreviewHarness {
  int turns = 0, cancels = 0;
  @override
  List<String> get suggestions => ['我的能力'];
  @override
  Future<List<String>> listFolders() async => ['/fixture/project'];
  @override
  Future<Map<String, dynamic>> abilityControl({
    String action = 'list',
    String? id,
    bool? enabled,
    int? revision,
    bool confirmImpact = false,
  }) async => {
    'revision': 0,
    'items': [
      for (final entry in const {
        'files': '文件与项目',
        'commands': '命令与代码',
        'desktop': '电脑与浏览器',
      }.entries)
        {
          'id': entry.key,
          'title': entry.value,
          'enabled': true,
          'status': '已开启',
          'description': 'fixture',
          'source': 'Pupu 内置',
          'manage': 'permissions',
          'impact': 'fixture',
        },
    ],
  };
  @override
  Future<CompanionReply> respond(String message) async {
    turns++;
    return super.respond(message);
  }

  @override
  Future<void> cancel() async {
    cancels++;
  }
}

class ForegroundHarness extends NavigationHarness {
  final pending = Completer<CompanionReply>();
  final received = <String>[];
  @override
  Future<CompanionReply> respond(String message) {
    received.add(message);
    return received.length == 1
        ? pending.future
        : Future.value(const CompanionReply('第二轮正常回复', PupuMood.idle));
  }
}

void main() {
  const desktop = MethodChannel('pupu/desktop'),
      data = MethodChannel('pupu/data');
  final revokes = <String>[];
  Future<NavigationHarness> boot(
    WidgetTester tester, {
    bool expanded = false,
    NavigationHarness? harness,
  }) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (call) async {
          if (call.method == 'setExpanded') {
            tester.view.physicalSize = const Size(1000, 720);
          }
          return null;
        });
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(data, (call) async {
          if (call.method == 'getCommandTrustedFolders') {
            return ['/fixture/project'];
          }
          if (call.method == 'operationTrust') {
            if ((call.arguments as Map)['action'] == 'revoke') {
              revokes.add((call.arguments as Map)['id']);
            }
            return [
              for (var i = 0; i < 12; i++)
                {
                  'id': 'grant-$i',
                  'label': '应用授权 $i',
                  'scope': '允许查看应用 $i\n${List.filled(30, '完整授权说明。').join()}',
                },
            ];
          }
          return null;
        });
    addTearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, null);
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(data, null);
    });
    final h = harness ?? NavigationHarness();
    await tester.pumpWidget(PupuApp(harness: h));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    if (expanded) {
      await tester.tap(find.byTooltip('展开窗口'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
    }
    await tester.enterText(find.byType(TextField), '返回后保留这份草稿');
    return h;
  }

  Future<void> settlePage(WidgetTester tester) async {
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
  }

  testWidgets(
    'foreground completion survives permission navigation and releases the next send',
    (tester) async {
      final h = ForegroundHarness();
      await boot(tester, harness: h);
      await tester.enterText(find.byType(TextField), '进行中的任务');
      await tester.testTextInput.receiveAction(TextInputAction.send);
      await tester.pump();
      await tester.tap(find.text('我的能力'));
      await settlePage(tester);
      final manage = find.descendant(
        of: find.byKey(const ValueKey('ability-row-files')),
        matching: find.text('管理权限'),
      );
      await tester.ensureVisible(manage);
      await tester.tap(manage);
      await settlePage(tester);
      h.pending.complete(const CompanionReply('任务的最终回复已保留', PupuMood.idle));
      await settlePage(tester);
      expect(find.byType(PupuSettings), findsOneWidget);
      await tester.tap(find.byTooltip('返回聊天'));
      await settlePage(tester);
      await tester.tap(find.byTooltip('返回聊天'));
      await settlePage(tester);
      expect(find.text('任务的最终回复已保留', findRichText: true), findsOneWidget);
      await tester.enterText(find.byType(TextField), '后续问题');
      await tester.testTextInput.receiveAction(TextInputAction.send);
      await settlePage(tester);
      expect(h.received, ['进行中的任务', '后续问题']);
      expect(h.cancels, 0);
      expect(find.text('第二轮正常回复', findRichText: true), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
  for (final expanded in [false, true]) {
    testWidgets(
      'settings abilities returns one level and retains draft in expanded=$expanded',
      (tester) async {
        final h = await boot(tester, expanded: expanded);
        await tester.tap(expanded ? find.text('设置') : find.byTooltip('设置'));
        await settlePage(tester);
        // 陪伴方式排到了最前面，「能力中心」不一定还在首屏。
        final ability = find.text('能力中心');
        await tester.ensureVisible(ability);
        await settlePage(tester);
        await tester.tap(ability);
        await settlePage(tester);
        expect(find.byType(AbilityCenter), findsOneWidget);
        await tester.tap(find.byTooltip('返回聊天'));
        await settlePage(tester);
        expect(find.byType(PupuSettings), findsOneWidget);
        expect(find.byType(AbilityCenter), findsNothing);
        await tester.tap(find.byTooltip('返回聊天'));
        await settlePage(tester);
        expect(
          tester.widget<TextField>(find.byType(TextField)).controller!.text,
          '返回后保留这份草稿',
        );
        expect(h.turns, 0);
        expect(h.cancels, 0);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }
  for (final entry in const {
    'files': '已授权文件夹',
    'commands': '沙箱内命令',
    'desktop': '始终允许的操作',
  }.entries) {
    testWidgets(
      '${entry.key} opens the visible permission section and returns through abilities',
      (tester) async {
        final h = await boot(tester);
        await tester.tap(find.text('我的能力'));
        await settlePage(tester);
        final manage = find.descendant(
          of: find.byKey(ValueKey('ability-row-${entry.key}')),
          matching: find.text('管理权限'),
        );
        await tester.ensureVisible(manage);
        await tester.pump(const Duration(milliseconds: 240));
        await tester.tap(manage);
        await settlePage(tester);
        expect(find.byType(PupuSettings), findsOneWidget);
        final header = tester.getRect(find.text(entry.value));
        expect(header.top, greaterThan(30));
        expect(
          header.bottom,
          lessThan(350),
          reason: 'requested section must be on screen, not just in the scroll tree',
        );
        if (entry.key == 'desktop') {
          expect(find.text('应用授权 11'), findsNothing);
          expect(find.textContaining('完整授权说明。'), findsNothing);
          await tester.ensureVisible(find.text('查看全部 12 项授权'));
          await tester.tap(find.text('查看全部 12 项授权'));
          await settlePage(tester);
          expect(find.text('应用授权 11'), findsOneWidget);
          await tester.ensureVisible(find.text('应用授权 0'));
          await tester.tap(find.text('应用授权 0'));
          await settlePage(tester);
          expect(find.textContaining('完整授权说明。'), findsOneWidget);
          await tester.tap(find.text('取消始终允许'));
          await settlePage(tester);
          expect(revokes.last, 'grant-0');
        }
        await tester.tap(find.byTooltip('返回聊天'));
        await settlePage(tester);
        expect(find.byType(AbilityCenter), findsOneWidget);
        await tester.tap(find.byTooltip('返回聊天'));
        await settlePage(tester);
        expect(
          tester.widget<TextField>(find.byType(TextField)).controller!.text,
          '返回后保留这份草稿',
        );
        expect(h.turns, 0);
        expect(h.cancels, 0);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }
  testWidgets(
    'remote settings is a link to one expanded form, then returns to settings',
    (tester) async {
      await boot(tester);
      await tester.tap(find.byTooltip('设置'));
      await settlePage(tester);
      expect(find.byType(RemoteSettings), findsNothing);
      await tester.ensureVisible(find.text('手机远程连接'));
      await tester.pump(const Duration(milliseconds: 240));
      await tester.tap(find.text('手机远程连接'));
      await settlePage(tester);
      expect(find.byType(AbilityCenter), findsOneWidget);
      expect(find.byType(RemoteSettings), findsOneWidget);
      final remoteSwitch = find.descendant(
        of: find.byType(RemoteSettings),
        matching: find.byType(SwitchListTile),
      );
      expect(tester.getRect(remoteSwitch).bottom, lessThan(350));
      await tester.tap(find.byTooltip('返回聊天'));
      await settlePage(tester);
      expect(find.byType(PupuSettings), findsOneWidget);
      expect(find.byType(RemoteSettings), findsNothing);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
}
