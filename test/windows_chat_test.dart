import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/agent/windows_shell.dart';
import 'package:pupu/widgets/windows_chat.dart';
import 'package:pupu/widgets/windows_panels.dart';

class _Chat extends CompanionHarness {
  bool secret = true;
  bool closed = false;
  final sent = <String>[];
  Completer<void>? hold;
  bool cancelled = false;
  @override
  Future<void> cancel() async {
    cancelled = true;
  }

  @override
  Future<CompanionSteerResult> steer({
    required String guidanceId,
    required String text,
    required String sessionId,
    required String targetRunId,
    required int runEpoch,
    List<CompanionAttachmentDraft> attachments = const [],
  }) async {
    onGuidance?.call(
      CompanionGuidance(phase: 'adopted', guidanceId: guidanceId, text: text),
    );
    return const CompanionSteerResult(
      accepted: true,
      reason: null,
      duplicate: false,
    );
  }

  final acknowledged = <String>[];
  @override
  Future<void> acknowledgeNotice(String id) async => acknowledged.add(id);
  Object? selected = 'not called';
  @override
  bool get imageInputSupported => true;

  @override
  bool get sensitiveInput => secret;
  @override
  String get initialReply => 'Enter key';
  @override
  List<String> get suggestions => const [];

  @override
  Future<CompanionHistory> listSessions() async => const CompanionHistory([
    CompanionSession(id: 'active', title: 'First'),
    CompanionSession(id: 'second', title: 'Second'),
  ], 'active');

  @override
  Future<CompanionTaskPage> listTasks({int offset = 0, int limit = 50}) async =>
      const CompanionTaskPage(
        tasks: [CompanionTask(id: 'one', title: 'Daily news')],
      );

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async {
    if (id == 'second') {
      return const [CompanionMessage('user', 'Another conversation')];
    }
    expect(id, 'active');
    return const [CompanionMessage('user', 'Previous message')];
  }

  @override
  Future<List<CompanionAttachmentDraft>> clipboardAttachments() async => [
    attachment,
  ];

  final attachment = CompanionAttachmentDraft(
    name: 'note.txt',
    mime: 'text/plain',
    bytesBase64: 'YQ==',
  );
  List<CompanionAttachmentDraft> staged = [];
  bool delivered = false;
  @override
  Future<List<CompanionAttachmentDraft>> chooseAttachments() async => [
    attachment,
  ];
  @override
  void stageAttachments(List<CompanionAttachmentDraft> drafts) =>
      staged = drafts;

  @override
  Future<CompanionSearchResult> searchSessions(String query) async =>
      const CompanionSearchResult([
        CompanionSearchHit(
          sessionId: 'second',
          title: 'Second',
          kind: 'chat',
          messageId: 'hit',
          snippet: 'found snippet',
        ),
      ]);

  @override
  Future<CompanionHistoryPage> openSearchHit(
    String id,
    String messageId,
  ) async {
    expect((id, messageId), ('second', 'hit'));
    return const CompanionHistoryPage(
      messages: [CompanionMessage('user', 'target message', id: 'hit')],
      total: 105,
      windowEnd: 1,
    );
  }

  @override
  Future<CompanionReply> respond(String message) async {
    sent.add(message);
    if (hold != null) {
      onRun?.call(
        const CompanionRun(requestId: '1', sessionId: 'chat', epoch: 1),
      );
      await hold!.future;
    }
    if (staged.isNotEmpty) {
      onAttachmentResult?.call([
        {
          'id': staged.single.id,
          'status': delivered ? 'sent' : 'prepared',
          'delivered': delivered,
        },
      ]);
    }
    if (message == 'readControls' || message == 'pressButton') {
      selected = await onWindowsAction?.call(message);
    }
    if (message == 'extension') {
      selected = await onWindowsAction?.call('extension', {
        'title': 'enable news',
        'detail': 'https://example.org/mcp',
        'canTrust': true,
      });
    }
    if (message == 'review' || message == 'edit') {
      selected = await onWindowsAction?.call('codexTask', {
        'binary': r'C:\tools\codex.exe',
        'cwd': r'C:\pupu project',
        'message': 'review this project',
        'edit': message == 'edit',
      });
    }
    if (message == 'workspace') {
      selected = await onWindowsAction?.call('workspace');
    }
    if (message == 'save') {
      selected = await onWindowsAction?.call('saveText', {
        'path': r'C:\My Project\report.md',
        'previous': 'Earlier text',
        'content': 'New text',
      });
    }
    if (message == 'inspect') selected = await onWindowsAction?.call('lines');
    secret = false;
    return const CompanionReply('OK', PupuMood.idle);
  }

  int attention = 0;
  bool sharedAvailable = true;

  @override
  Future<CompanionSharedSpaceStatus> sharedSpaceStatus() async =>
      CompanionSharedSpaceStatus(
        attention: attention,
        boards: sharedAvailable ? 1 : 0,
      );

  @override
  void dispose() => closed = true;
}

class _PathChat extends _Chat {
  static const path = r'C:\Users\a27\Downloads\pupu\report.xlsx';

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async => const [CompanionMessage('assistant', path)];
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  testWidgets(
    'Queue edits, deletion and adopted guidance preserve unsent text',
    (tester) async {
      final chat = _Chat()
        ..secret = false
        ..hold = Completer<void>()
        ..recoveredDraft = 'recover';
      await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
      await tester.pumpAndSettle();
      expect(find.text('recover'), findsOneWidget);
      expect(chat.sent, isEmpty);
      Future<void> submit(String text) async {
        await tester.enterText(find.byType(TextField), text);
        await tester.testTextInput.receiveAction(TextInputAction.send);
        await tester.pump();
      }

      await submit('a');
      await submit('b');
      await tester.tap(find.text('修改'));
      await tester.pump();
      await submit('c');
      await tester.tap(find.byTooltip('删除'));
      await tester.pump();
      await submit('d');
      await tester.tap(find.text('插入'));
      await tester.pump();
      await submit('e');
      await tester.enterText(find.byType(TextField), 'draft');
      chat.hold!.complete();
      await tester.pumpAndSettle();
      expect(chat.sent, ['a', 'e']);
      expect(find.text('draft'), findsOneWidget);
    },
  );

  testWidgets('Stop dismisses an approval and cancels the Windows turn', (
    tester,
  ) async {
    final chat = _Chat()..secret = false;
    await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'extension');
    await tester.tap(find.byIcon(Icons.arrow_upward_rounded));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 350));
    await tester.tap(find.text('停止'));
    await tester.pumpAndSettle();
    expect(chat.cancelled, isTrue);
    expect(find.text('enable news'), findsNothing);
    expect(chat.selected, isNot(true));
  });

  testWidgets('Login is opt-in and unavailable outside an installed copy', (
    tester,
  ) async {
    const channel = MethodChannel('pupu/windows');
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    int state = -1;
    final changes = <bool>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      expect(call.method, 'loginStart');
      if (call.arguments is bool) {
        changes.add(call.arguments as bool);
        state = call.arguments == true ? 1 : 0;
      }
      return state;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    await tester.pumpWidget(
      MaterialApp(
        home: WindowsPanelDialog(panel: WindowsPanel.system, harness: _Chat()),
      ),
    );
    await tester.pumpAndSettle();
    final toggle = find.byType(SwitchListTile);
    expect(tester.widget<SwitchListTile>(toggle).onChanged, isNull);
    state = 0;
    await tester.tap(find.byIcon(Icons.refresh));
    await tester.pumpAndSettle();
    expect(changes, isEmpty);
    for (final value in [true, false]) {
      await tester.tap(toggle);
      await tester.pumpAndSettle();
      expect(tester.widget<SwitchListTile>(toggle).value, value);
    }
    expect(changes, [true, false]);
  });
  testWidgets('Windows chat opens a local path in Explorer', (tester) async {
    const channel = MethodChannel('pupu/windows');
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final calls = <MethodCall>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call);
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final chat = _PathChat()..secret = false;
    await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
    await tester.pumpAndSettle();
    expect(find.text(_PathChat.path), findsOneWidget);
    await tester.tap(find.text(_PathChat.path));
    await tester.pumpAndSettle();
    final open = calls.where((call) => call.method == 'openLocalPath');
    expect(open, hasLength(1));
    expect((open.single.arguments as Map)['path'], _PathChat.path);
  });

  testWidgets('Shared space row shows unread dot in the Windows spaces panel', (
    tester,
  ) async {
    final chat = _Chat();
    await tester.pumpWidget(
      MaterialApp(
        home: WindowsPanelDialog(panel: WindowsPanel.spaces, harness: chat),
      ),
    );
    await tester.pumpAndSettle();
    const dot = ValueKey('windows-shared-space-dot');
    expect(find.byKey(dot), findsNothing);

    chat.sharedAvailable = false;
    chat.onSharedSpace?.call();
    await tester.pumpAndSettle();
    expect(
      find.byKey(const ValueKey('windows-shared-space-entry')),
      findsNothing,
      reason: 'no created or joined shared board means no shared-space row',
    );
    expect(find.text('创建共享空间'), findsOneWidget);
    expect(find.text('加入共享空间'), findsOneWidget);

    chat.sharedAvailable = true;
    chat.attention = 2;
    chat.onSharedSpace?.call();
    await tester.pumpAndSettle();
    expect(find.byKey(dot), findsOneWidget);

    chat.attention = 0;
    chat.onSharedSpace?.call();
    await tester.pumpAndSettle();
    expect(find.byKey(dot), findsNothing);
  });

  testWidgets('Tray alerts keep reminder content and focus inside the app', (
    tester,
  ) async {
    const channel = MethodChannel('pupu/windows');
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final calls = <MethodCall>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call);
      return call.method == 'notifyInTray' ? false : null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final chat = _Chat()..secret = false;
    await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
    await tester.pumpAndSettle();
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    chat.onNotice!(
      const CompanionNotice(
        id: 'n',
        title: 'private title',
        text: 'private body',
        kind: 'reminder',
      ),
    );
    await tester.pumpAndSettle();
    expect(
      calls.where((c) => c.method == 'notifyInTray').single.arguments,
      '有新提醒，点击查看。',
    );
    expect(calls.any((c) => c.method == 'showChat'), isFalse);
    expect(find.textContaining('private body'), findsNothing);
    expect(chat.acknowledged, isEmpty);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(find.textContaining('private body'), findsOneWidget);
    expect(chat.acknowledged, ['n']);
  });
  testWidgets('Control names and button invocation require separate review', (
    tester,
  ) async {
    const channel = MethodChannel('pupu/windows');
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    int clicks = 0;
    messenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'windows') return ['Fixture app'];
      if (call.method == 'controls') {
        return [
          {'name': 'Next', 'id': '/1/2'},
        ];
      }
      if (call.method == 'pressControl') {
        expect(call.arguments['id'], '/1/2');
        clicks++;
        return true;
      }
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final chat = _Chat()..secret = false;
    await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
    await tester.pumpAndSettle();
    Future<void> tap(Finder target) async {
      await tester.tap(target);
      await tester.pump(const Duration(milliseconds: 300));
      await tester.pump(const Duration(milliseconds: 300));
    }

    for (final operation in ['readControls', 'pressButton', 'pressButton']) {
      await tester.enterText(find.byType(TextField), operation);
      await tap(find.byIcon(Icons.arrow_upward_rounded));
      await tap(find.text('Fixture app'));
      if (operation == 'pressButton') await tap(find.text('Next'));
      expect(clicks, 0);
      final refuse = chat.sent.length == 2;
      await tap(find.text(refuse ? '拒绝' : '确认这次操作'));
      await tester.pumpAndSettle();
      if (operation == 'readControls') expect(chat.selected, ['Next']);
      if (refuse) expect(chat.selected, isNull);
    }
    expect(clicks, 1);
  });
  test('Windows local paths open through the native shell', () async {
    const channel = MethodChannel('pupu/windows');
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final calls = <MethodCall>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call);
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    const path = r'C:\Users\a27\Downloads\pupu\report.xlsx';
    await WindowsShell.openLocalPath(path);
    expect(calls.single.method, 'openLocalPath');
    expect((calls.single.arguments as Map)['path'], path);
    await expectLater(
      WindowsShell.openLocalPath('https://example.com/file'),
      throwsFormatException,
    );
    await expectLater(
      WindowsShell.openLocalPath(r'relative\file.txt'),
      throwsFormatException,
    );
  });
  test(
    'Space tickets use WebView2 first, falling back only before navigation',
    () async {
      const channel = MethodChannel('pupu/windows');
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      final calls = <String>[];
      bool supported = true;
      messenger.setMockMethodCallHandler(channel, (call) async {
        calls.add(call.method);
        return call.method == 'openSpace' ? supported : null;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
      final url = 'http://127.0.0.1:8010/local-space#${'a' * 43}';
      await WindowsShell.openSpace(url);
      await WindowsShell.openSpace(
        'http://127.0.0.1:8010/boards?dialog=create',
      );
      expect(calls, ['openSpace', 'openSpace']);
      supported = false;
      await WindowsShell.openSpace(url);
      expect(calls, ['openSpace', 'openSpace', 'openSpace', 'openURL']);
      for (final invalid in [
        url.replaceFirst('127.0.0.1', 'example.org'),
        url.replaceFirst('local-space', 'hub'),
        url.substring(0, url.length - 1),
        'http://127.0.0.1:8010/boards?dialog=other',
      ]) {
        await expectLater(
          WindowsShell.openSpace(invalid),
          throwsFormatException,
        );
      }
      expect(calls, hasLength(4));
    },
  );
  testWidgets(
    'Trust belongs to an extension only, Codex requires a fresh decision',
    (tester) async {
      final chat = _Chat()..secret = false;
      await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
      await tester.pumpAndSettle();
      for (final input in ['extension', 'review', 'edit']) {
        await tester.enterText(find.byType(TextField), input);
        await tester.tap(find.byIcon(Icons.arrow_upward_rounded));
        await tester.pump(const Duration(milliseconds: 300));
        await tester.pump(const Duration(milliseconds: 300));
        if (input == 'extension') {
          expect(find.text('https://example.org/mcp'), findsOneWidget);
          await tester.tap(find.text('始终允许此扩展'));
        } else {
          expect(find.text('始终允许此扩展'), findsNothing);
          expect(
            find.text(input == 'edit' ? '允许 Codex 修改项目？' : '请 Codex 只读检查项目？'),
            findsOneWidget,
          );
          expect(
            find.textContaining(r'C:\pupu project', findRichText: true),
            findsOneWidget,
          );
          await tester.tap(find.text(input == 'edit' ? '拒绝' : '确认这次操作'));
        }
        await tester.pumpAndSettle();
        expect(
          chat.selected,
          input == 'extension'
              ? 'always'
              : input == 'edit'
              ? null
              : true,
        );
      }
    },
  );

  testWidgets('Review each save locally and keep folder access separate', (
    tester,
  ) async {
    final chat = _Chat()..secret = false;
    await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
    await tester.pumpAndSettle();
    expect(await chat.onWindowsAction!('workspace'), isNull);
    for (final input in ['workspace', 'save', 'save']) {
      await tester.enterText(find.byType(TextField), input);
      await tester.tap(find.byIcon(Icons.arrow_upward_rounded));
      await tester.pump(const Duration(milliseconds: 300));
      await tester.pump(const Duration(milliseconds: 300));
      if (input == 'workspace') {
        expect(find.text('本轮允许读取所选文件夹？'), findsOneWidget);
      } else {
        expect(find.text('替换文件内容？'), findsOneWidget);
        expect(find.text(r'C:\My Project\report.md'), findsOneWidget);
        expect(find.text('Earlier text'), findsOneWidget);
        expect(find.text('New text'), findsOneWidget);
      }
      final allow = chat.sent.length == 3;
      await tester.tap(find.text(allow ? '确认这次操作' : '拒绝'));
      await tester.pumpAndSettle();
      expect(chat.selected, input == 'workspace' ? null : allow);
    }
  });

  testWidgets('Ctrl+V pastes files into the composer', (tester) async {
    final chat = _Chat()..secret = false;
    await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(TextField));
    await tester.pumpAndSettle();
    await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyV);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
    await tester.pumpAndSettle();
    expect(find.byType(InputChip), findsOneWidget);
    expect(chat.sent, isEmpty);
  });
  testWidgets('Search jumps to the matching message and can return to latest', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1100, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final chat = _Chat()..secret = false;
    await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byWidgetPredicate(
        (w) => w is TextField && w.decoration?.hintText == '搜索会话',
      ),
      'found',
    );
    await tester.pump(const Duration(milliseconds: 350));
    await tester.pumpAndSettle();
    await tester.tap(find.text('found snippet'));
    await tester.pumpAndSettle();
    expect(find.text('target message'), findsOneWidget);
    await tester.tap(find.text('返回最新消息'));
    await tester.pumpAndSettle();
    expect(find.text('Another conversation'), findsOneWidget);
  });

  testWidgets('Attachments stay in their session until delivery is confirmed', (
    tester,
  ) async {
    final chat = _Chat()..secret = false;
    await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.attach_file));
    await tester.pumpAndSettle();
    expect(find.byType(InputChip), findsOneWidget);
    for (final title in ['Second', 'First']) {
      await tester.tap(find.byIcon(Icons.forum_outlined));
      await tester.pumpAndSettle();
      await tester.tap(find.text(title));
      await tester.pumpAndSettle();
      expect(
        find.byType(InputChip),
        title == 'First' ? findsOneWidget : findsNothing,
      );
    }
    for (final delivered in [false, true]) {
      chat.delivered = delivered;
      await tester.tap(find.byIcon(Icons.arrow_upward_rounded));
      await tester.pumpAndSettle();
      expect(find.byType(InputChip), delivered ? findsNothing : findsOneWidget);
    }
    expect(chat.sent, hasLength(2));
  });
  testWidgets(
    'Windows file inspection requires an active local turn and a fresh decision',
    (tester) async {
      final chat = _Chat()..secret = false;
      await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
      await tester.pumpAndSettle();
      expect(await chat.onWindowsAction!('lines'), isNull);
      expect(find.byIcon(Icons.screen_share_outlined), findsOneWidget);
      for (int i = 0; i < 2; i++) {
        await tester.enterText(find.byType(TextField), 'inspect');
        await tester.tap(find.byIcon(Icons.arrow_upward_rounded));
        await tester.pump(const Duration(milliseconds: 300));
        await tester.pump(const Duration(milliseconds: 300));
        expect(find.byType(AlertDialog), findsOneWidget);
        await tester.tap(find.text('拒绝'));
        await tester.pumpAndSettle();
        expect(chat.selected, isNull);
      }
    },
  );
  testWidgets(
    'Windows model management offers helpers and omits Mac Live settings',
    (tester) async {
      final chat = _Chat()..secret = false;
      await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.more_horiz));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.tune));
      await tester.pumpAndSettle();
      expect(find.text('分身用的模型'), findsOneWidget);
      expect(find.text('Live 用的模型'), findsNothing);
    },
  );

  testWidgets('Windows exposes the model form outside the chat draft', (
    tester,
  ) async {
    final chat = _Chat()..secret = false;
    await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'unsent');
    await tester.tap(find.byIcon(Icons.more_horiz));
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.psychology_outlined));
    await tester.pumpAndSettle();
    expect(find.text('获取模型列表'), findsOneWidget);
    await tester.tap(find.text('取消').last);
    await tester.pumpAndSettle();
    expect(find.text('unsent'), findsOneWidget);
  });

  testWidgets('Windows sessions isolate drafts and expose saved tasks', (
    tester,
  ) async {
    final chat = _Chat()..secret = false;
    await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'first draft');
    for (final title in ['Second', 'First']) {
      await tester.tap(find.byIcon(Icons.forum_outlined));
      await tester.pumpAndSettle();
      await tester.tap(find.text(title));
      await tester.pumpAndSettle();
      if (title == 'Second') {
        expect(find.text('first draft'), findsNothing);
        expect(find.text('Another conversation'), findsOneWidget);
      }
    }
    expect(find.text('first draft'), findsOneWidget);
    await tester.tap(find.byIcon(Icons.more_horiz));
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.alarm_outlined));
    await tester.pumpAndSettle();
    expect(find.text('Daily news'), findsOneWidget);
  });

  testWidgets('Restores history and never echoes the key into the chat', (
    tester,
  ) async {
    final chat = _Chat();
    await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
    await tester.pumpAndSettle();
    final field = find.byType(TextField);
    expect(find.text('Previous message'), findsOneWidget);
    expect(tester.widget<TextField>(field).obscureText, isTrue);
    expect(find.byIcon(Icons.mic_none), findsNothing);
    expect(find.byIcon(Icons.screen_share_outlined), findsNothing);
    expect(find.byIcon(Icons.volume_up_outlined), findsNothing);
    await tester.enterText(field, 'sample-secret');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pumpAndSettle();
    expect(
      find.textContaining('sample-secret', findRichText: true),
      findsNothing,
    );
    expect(tester.widget<TextField>(field).obscureText, isFalse);
    await tester.enterText(field, '你好');
    await tester.tap(find.byIcon(Icons.arrow_upward_rounded));
    await tester.pumpAndSettle();
    expect(chat.sent, ['sample-secret', '你好']);
    expect(find.text('你好'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    expect(chat.closed, isTrue);
  });
}
