import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';
import 'package:pupu/ui/pupu_ui.dart';

/// 项目不是只能有一个：给第二条会话设成项目，第一条也得还在，而且能一次看到全部。
class _ProjectBook extends CompanionHarness {
  final projects = <String, ({String root, String brief, String icon})>{};
  final calls = <String>[];

  String activeId = 'main';

  /// 后端拒绝（比如主会话、任务会话）时，界面得说一声，不能默默什么都不发生。
  bool refuseCalls = false;

  List<CompanionSession> get _sessions => [
    for (final entry in {'main': '主对话', 'a': '第一条', 'b': '第二条'}.entries)
      CompanionSession(
        id: entry.key,
        title: entry.value,
        kind: projects.containsKey(entry.key) ? 'project' : 'chat',
        isDefault: entry.key == 'main',
        projectRoot: projects[entry.key]?.root ?? '',
        projectBrief: projects[entry.key]?.brief ?? '',
        projectIcon: projects[entry.key]?.icon ?? '',
      ),
  ];

  @override
  Future<CompanionReply> respond(String message) async =>
      const CompanionReply('好呀', PupuMood.idle);

  @override
  Future<CompanionHistory> listSessions() async =>
      CompanionHistory(_sessions, activeId);

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async {
    if (activate) activeId = id;
    return [CompanionMessage('user', '$id 里的话', id: 'm-$id')];
  }

  @override
  Future<void> setProject(
    String id, {
    String root = '',
    String brief = '',
    String icon = '',
  }) async {
    calls.add(id);
    if (refuseCalls) throw Exception('DEFAULT_SESSION_NOT_PROJECT');
    projects[id] = (root: root, brief: brief, icon: icon);
  }

  @override
  Future<void> clearProject(String id) async {
    projects.remove(id);
  }
}

void main() {
  const desktop = MethodChannel('pupu/desktop');

  late _ProjectBook harness;

  Future<void> pumpApp(WidgetTester tester) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (call) async {
          if (call.method == 'setMode' || call.method == 'setRegions') {
            tester.view.physicalSize = const Size(1280, 900);
          }
          return null;
        });
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.pump();
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
  }

  /// 打开某条会话的设置页，把它设成项目。
  Future<void> makeProject(
    WidgetTester tester,
    String title,
    String brief,
  ) async {
    await tester.tap(find.text(title));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await tester.tap(find.text('设置'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    // 权限与数据默认收起，先展开。
    await tester.ensureVisible(find.text('权限与数据'));
    await tester.pump();
    await tester.tap(find.text('权限与数据'));
    await tester.pump();

    final button = find.text('把这个会话设为项目');
    await tester.ensureVisible(button);
    await tester.pump();
    await tester.tap(button);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));

    await tester.enterText(find.byType(EditableText).last, brief);
    await tester.pump();
    await tester.tap(find.text('保存'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
  }

  setUp(() => harness = _ProjectBook());

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, null);
  });

  testWidgets('two conversations can both be projects', (tester) async {
    await pumpApp(tester);

    await makeProject(tester, '第一条', '打水漂的玩法');
    expect(harness.calls, ['a']);

    await makeProject(tester, '第二条', '结算界面');
    expect(
      harness.calls,
      ['a', 'b'],
      reason: '第二次设置必须落到第二条会话上，不能还改第一条',
    );
    expect(harness.projects.keys.toSet(), {'a', 'b'}, reason: '两条都得是项目');

    // 侧栏两行都带项目标签（设置页里那个区块标题不算）。
    final taggedTiles = find.ancestor(
      of: find.text('项目'),
      matching: find.byType(PupuNavigationTile),
    );
    expect(taggedTiles.evaluate().length, 2, reason: '两条会话都得显示是项目');

    // 设置页把两个项目都列出来，点一行就能跳过去，不用先去侧栏找。
    expect(find.text('已有项目'), findsOneWidget);
    expect(find.text('打水漂的玩法'), findsWidgets);
    expect(find.text('结算界面'), findsWidgets);
  });

  testWidgets('the sidebar row menu sets a project without opening it', (
    tester,
  ) async {
    await pumpApp(tester);

    await tester.tap(find.text('第二条'), buttons: kSecondaryButton);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    expect(find.text('取消项目'), findsNothing, reason: '还不是项目，就没有取消项');

    await tester.tap(find.text('把这个会话设为项目'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    await tester.enterText(find.byType(EditableText).last, '结算界面');
    await tester.pump();
    await tester.tap(find.text('保存'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(harness.calls, ['b'], reason: '右键设的是右键那一条，不是当前打开的那一条');
    expect(harness.projects['b']?.brief, '结算界面');
    expect(harness.activeId, 'main', reason: '右键设项目不该把窗口切走');
  });

  testWidgets('the main conversation cannot be made a project', (tester) async {
    await pumpApp(tester);

    // 右侧菜单：主会话没有项目项，图还是能清。
    await tester.tap(find.text('主对话'), buttons: kSecondaryButton);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    expect(find.text('把这个会话设为项目'), findsNothing);
    expect(find.text('修改项目'), findsNothing);
    expect(find.text('清除本会话的图片'), findsOneWidget);
    await tester.tapAt(const Offset(5, 5));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));

    // 设置页也不再给按钮，而是一句话说明。
    await tester.tap(find.text('主对话'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await tester.tap(find.text('设置'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    // 权限与数据默认收起，先展开。
    await tester.ensureVisible(find.text('权限与数据'));
    await tester.pump();
    await tester.tap(find.text('权限与数据'));
    await tester.pump();
    expect(find.text('把这个会话设为项目'), findsNothing);
    expect(find.text('主会话不参与项目：它负责派活，不接活。'), findsOneWidget);
  });

  testWidgets('a backend refusal is said out loud, not swallowed', (
    tester,
  ) async {
    await pumpApp(tester);
    harness.refuseCalls = true;

    await tester.tap(find.text('第二条'), buttons: kSecondaryButton);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    await tester.tap(find.text('把这个会话设为项目'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    await tester.enterText(find.byType(EditableText).last, '结算界面');
    await tester.pump();
    await tester.tap(find.text('保存'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(harness.calls, ['b']);
    expect(harness.projects, isEmpty);
    expect(find.text('主会话不参与项目：它负责派活，不接活。'), findsOneWidget,
        reason: '后端拒绝码得翻成人话，不能把 Exception: DEFAULT_SESSION_NOT_PROJECT 直接甩给人');
  });

  testWidgets('setting a project does not leave a toast covering the sidebar', (
    tester,
  ) async {
    await pumpApp(tester);
    await makeProject(tester, '第一条', '打水漂的玩法');

    // 提示条会盖住侧栏底部几秒，那几秒里点「设置」什么都不该——所以设置成功不弹提示。
    expect(find.byType(SnackBar), findsNothing);
  });
}
