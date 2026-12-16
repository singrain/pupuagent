import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/widgets/project_dialog.dart';
import 'package:pupu/widgets/pupu_icon.dart';

// Icons store ids, not drawings: an old id may be unknown to a new version and must
// fall back to default, never a blank.
void main() {
  final saved = <(String, String, String)?>[];

  setUp(saved.clear);

  test('an icon id this build cannot draw falls back to the default', () {
    expect(projectSymbol('gamepad'), PupuSymbol.gamepad);
    expect(projectSymbol(''), PupuSymbol.folder);
    // This symbol exists, just isn't a project icon.
    expect(projectSymbol('settings'), PupuSymbol.folder);
    expect(projectSymbol('no-such-icon'), PupuSymbol.folder);
    expect(projectIconIds, contains(defaultProjectIcon));
  });

  test('a sidebar row shows what kind of conversation it is', () {
    CompanionSession make({
      String kind = 'chat',
      String icon = '',
      String channel = '',
    }) => CompanionSession(
      id: 's',
      title: 't',
      kind: kind,
      projectIcon: icon,
      sourceChannel: channel,
    );
    expect(sessionSymbol(make(kind: 'project', icon: 'gamepad')), PupuSymbol.gamepad);
    // No icon chosen for the project: give the default, not mixed in with ordinary chats.
    expect(sessionSymbol(make(kind: 'project')), PupuSymbol.folder);
    expect(sessionSymbol(make(kind: 'task')), PupuSymbol.clock);
    expect(
      sessionSymbol(make(channel: 'wecom')),
      PupuSymbol.wecom,
    );
    expect(sessionSymbol(make()), PupuSymbol.chat);
  });

  /// Open the project dialog once; the triplet passed to save lands in saved.
  Future<void> openDialog(WidgetTester tester, {String icon = ''}) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () async {
              saved.add(
                await showDialog<(String, String, String)>(
                  context: context,
                  builder: (_) => ProjectDialog(
                    title: '项目：打水漂',
                    root: '',
                    brief: '玩水漂',
                    icon: icon,
                  ),
                ),
              );
            },
            child: const Text('打开'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('打开'));
    await tester.pumpAndSettle();
  }

  testWidgets('picking an icon and saving hands it back', (tester) async {
    await openDialog(tester);
    // The picker is all PupuIcon, in projectIconIds order.
    await tester.tap(
      find.byType(PupuIcon).at(projectIconIds.indexOf('gamepad')),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('保存'));
    await tester.pumpAndSettle();
    expect(find.byType(ProjectDialog), findsNothing);
    expect(saved.single, ('', '玩水漂', 'gamepad'));
  });

  testWidgets('a project that never picked one saves the default', (
    tester,
  ) async {
    await openDialog(tester);
    expect(
      tester.widgetList<PupuIcon>(find.byType(PupuIcon)).length,
      projectIconIds.length,
    );
    await tester.tap(find.text('保存'));
    await tester.pumpAndSettle();
    expect(saved.single?.$3, defaultProjectIcon);
  });

  testWidgets('an existing choice is kept when the dialog reopens', (
    tester,
  ) async {
    await openDialog(tester, icon: 'chart');
    await tester.tap(find.text('保存'));
    await tester.pumpAndSettle();
    expect(saved.single?.$3, 'chart');
  });
}
