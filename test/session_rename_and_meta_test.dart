import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';
import 'package:pupu/widgets/pupu_icon.dart';

DateTime _todayAt(int hour, int minute) {
  final now = DateTime.now();
  return DateTime(now.year, now.month, now.day, hour, minute);
}

class _ChatHarness extends CompanionHarness {
  _ChatHarness()
    : sessions = [
        const CompanionSession(id: 'one', title: '旧会话'),
        const CompanionSession(id: 'two', title: '当前会话', isDefault: true),
      ];

  final List<CompanionSession> sessions;
  String active = 'two';
  int opens = 0;
  Duration openDelay = Duration.zero;
  final renames = <String, String>{};

  List<CompanionMessage> messagesFor(String id) => [
    CompanionMessage('user', '第一段话题', at: _todayAt(9, 5)),
    CompanionMessage('assistant', '第一段回复', at: _todayAt(9, 6)),
  ];

  @override
  Future<CompanionHistory> listSessions() async =>
      CompanionHistory(sessions, active);

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async {
    opens++;
    await Future<void>.delayed(openDelay);
    if (activate) active = id;
    return messagesFor(id);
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

/// One assistant message only, so the hover assertions cannot pick the wrong row.
class _SingleMessageHarness extends _ChatHarness {
  @override
  List<CompanionMessage> messagesFor(String id) => [
    CompanionMessage('assistant', '第一段回复', at: _todayAt(9, 6)),
  ];
}

/// Opens the compact card and expands it into the large window, exactly the way the
/// existing expanded-window tests do: the native side answers `setExpanded` and the
/// test drives the view size from that call.
Future<void> _openExpanded(
  WidgetTester tester,
  CompanionHarness harness,
) async {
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
  testWidgets(
    'expanded user bubbles stay right aligned beside left aligned replies',
    (tester) async {
      await _openExpanded(tester, _ChatHarness());
      final user = find.text('第一段话题');
      final reply = find.text('第一段回复', findRichText: true);
      final list = find.ancestor(of: user, matching: find.byType(ListView));
      final before = tester.getRect(user);
      expect(before.right, closeTo(tester.getRect(list).right - 14, 1));
      expect(tester.getTopLeft(reply).dx, lessThan(before.left - 100));
      final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await mouse.addPointer(location: tester.getCenter(user));
      await tester.pump();
      expect(tester.getRect(user), before);
      await mouse.removePointer();
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('a second click on the open session edits its title in place', (
    tester,
  ) async {
    final harness = _ChatHarness();
    await _openExpanded(tester, harness);

    final opensBefore = harness.opens;
    harness.openDelay = const Duration(seconds: 1);
    // First click selects; only the same, already-selected row opens the editor,
    // so ordinary browsing never turns into a rename.
    await tester.tap(find.text('当前会话'));
    await tester.pump();
    expect(find.widgetWithText(TextField, '当前会话'), findsNothing);

    await tester.tap(find.text('当前会话'));
    await tester.pump();
    final editor = find.widgetWithText(TextField, '当前会话');
    expect(editor, findsOneWidget);
    expect(
      harness.opens,
      opensBefore,
      reason: 'Double clicking the open chat must not reload history',
    );
    final field = tester.widget<TextField>(editor);
    expect(field.decoration!.focusedBorder, InputBorder.none);
    expect(field.decoration!.contentPadding, EdgeInsets.zero);
    expect(tester.getSize(editor).height, lessThan(32));

    await tester.enterText(editor, '改好的名字');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pump();
    await tester.pump();

    expect(harness.renames['two'], '改好的名字');
    expect(find.text('改好的名字'), findsOneWidget);
    expect(find.byType(TextField), findsOneWidget);
  });

  testWidgets('hover reveals the copy affordance and never shifts the layout', (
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

    final harness = _SingleMessageHarness();
    await _openExpanded(tester, harness);

    final body = find.text('第一段回复', findRichText: true);
    final icon = find.byWidgetPredicate(
      (widget) => widget is PupuIcon && widget.symbol == PupuSymbol.copy,
    );
    // The slot is always reserved, so the icon exists from the start but stays
    // fully transparent and non-interactive until the pointer rests on the message.
    expect(icon, findsOneWidget);
    expect(_affordanceOpacity(tester, icon), 0);

    final bodyTopBefore = tester.getTopLeft(body);
    final bodySizeBefore = tester.getSize(body);

    final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
    await mouse.addPointer(location: Offset.zero);
    addTearDown(mouse.removePointer);
    // The avatar keeps a slow idle animation, so pumpAndSettle never settles here.
    await mouse.moveTo(tester.getCenter(body));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(_affordanceOpacity(tester, icon), inExclusiveRange(0, 1));
    expect(tester.getTopLeft(body), bodyTopBefore);
    await tester.pump(const Duration(milliseconds: 100));

    expect(_affordanceOpacity(tester, icon), 1);
    expect(find.text('09:06'), findsOneWidget);
    // Hovering must not change the message's own geometry or its place on screen.
    expect(tester.getTopLeft(body), bodyTopBefore);
    expect(tester.getSize(body), bodySizeBefore);

    await tester.tap(icon);
    await tester.pump();
    expect(copied, '第一段回复');
    // Let the copy confirmation timer finish so it cannot leak past the test.
    await tester.pump(const Duration(milliseconds: 1300));

    await mouse.moveTo(const Offset(5, 5));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(_affordanceOpacity(tester, icon), inExclusiveRange(0, 1));
    expect(tester.getTopLeft(body), bodyTopBefore);
    await tester.pump(const Duration(milliseconds: 100));
    expect(_affordanceOpacity(tester, icon), 0);
    expect(tester.getTopLeft(body), bodyTopBefore);
    expect(tester.getSize(body), bodySizeBefore);
  });
}

double _affordanceOpacity(WidgetTester tester, Finder icon) {
  final opacity = tester.widget<FadeTransition>(
    find.ancestor(of: icon, matching: find.byType(FadeTransition)).first,
  );
  return opacity.opacity.value;
}
