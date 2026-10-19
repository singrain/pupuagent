import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

class _ChatHarness extends CompanionHarness {
  _ChatHarness()
    : sessions = [
        const CompanionSession(id: 'one', title: '旧会话'),
        const CompanionSession(id: 'two', title: '当前会话', isDefault: true),
      ];

  final List<CompanionSession> sessions;
  String active = 'two';
  final renames = <String, String>{};

  @override
  Future<CompanionHistory> listSessions() async =>
      CompanionHistory(sessions, active);

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async {
    if (activate) active = id;
    return [
      CompanionMessage('user', '第一段话题', at: DateTime(2026, 10, 19, 9, 5)),
      CompanionMessage('assistant', '第一段回复', at: DateTime(2026, 10, 19, 9, 6)),
    ];
  }

  @override
  Future<void> renameSession(String id, String title) async {
    renames[id] = title;
    var index = -1;
    for (var i = 0; i < sessions.length; i++) {
      if (sessions[i].id == id) {
        index = i;
        break;
      }
    }
    if (index < 0) return;
    final old = sessions[index];
    sessions[index] = CompanionSession(
      id: old.id,
      title: title,
      kind: old.kind,
      updatedAt: old.updatedAt,
      isDefault: old.isDefault,
    );
  }

  @override
  Future<CompanionReply> respond(String message) async =>
      throw UnimplementedError();
}

/// Opens the compact card and expands it into the large window, exactly the way the
/// existing expanded-window tests do: the native side answers `setExpanded` and the
/// test drives the view size from that call.
Future<void> _openExpanded(WidgetTester tester, CompanionHarness harness) async {
  tester.view.physicalSize = const Size(380, 524);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  const desktop = MethodChannel('pupu/desktop');
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(desktop, (call) async {
        if (call.method == 'setExpanded') {
          tester.view.physicalSize = call.arguments == true
              ? const Size(1000, 720)
              : const Size(380, 524);
        }
        return null;
      });
  addTearDown(
    () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, null),
  );
  await tester.pumpWidget(PupuApp(harness: harness));
  await tester.tapAt(const Offset(190, 464));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
  await tester.tap(find.byTooltip('展开窗口'));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
}

void main() {
  testWidgets('a second click on the open session edits its title in place', (
    tester,
  ) async {
    final harness = _ChatHarness();
    await _openExpanded(tester, harness);

    // First click selects; only the same, already-selected row opens the editor,
    // so ordinary browsing never turns into a rename.
    await tester.tap(find.text('当前会话'));
    await tester.pump();
    expect(find.widgetWithText(TextField, '当前会话'), findsNothing);

    await tester.tap(find.text('当前会话'));
    await tester.pump();
    final editor = find.widgetWithText(TextField, '当前会话');
    expect(editor, findsOneWidget);

    await tester.enterText(editor, '改好的名字');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pump();
    await tester.pump();

    expect(harness.renames['two'], '改好的名字');
    expect(find.text('改好的名字'), findsOneWidget);
    expect(find.byType(TextField), findsOneWidget);
  });

  testWidgets('hovering a message reveals a copy icon and its send time', (
    tester,
  ) async {
    String? copied;
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') {
        copied = (call.arguments as Map)['text'] as String?;
      }
      return null;
    });
    addTearDown(
      () => messenger.setMockMethodCallHandler(SystemChannels.platform, null),
    );

    final harness = _ChatHarness();
    await _openExpanded(tester, harness);
    expect(find.byIcon(Icons.copy_rounded), findsNothing);

    final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
    await mouse.addPointer(location: Offset.zero);
    addTearDown(mouse.removePointer);
    await mouse.moveTo(
      tester.getCenter(find.text('第一段回复', findRichText: true)),
    );
    // The avatar keeps a slow idle animation, so pumpAndSettle never settles here.
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    expect(find.byIcon(Icons.copy_rounded), findsOneWidget);
    expect(find.text('09:06'), findsOneWidget);
    // The message body itself never greys out, only the affordance appears.
    expect(find.text('第一段回复', findRichText: true), findsOneWidget);

    await tester.tap(find.byIcon(Icons.copy_rounded));
    await tester.pump();
    expect(copied, '第一段回复');
    // Let the copy confirmation timer finish so it cannot leak past the test.
    await tester.pump(const Duration(milliseconds: 1300));

    await mouse.moveTo(const Offset(5, 5));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.byIcon(Icons.copy_rounded), findsNothing);
    expect(find.text('09:06'), findsNothing);
  });
}
